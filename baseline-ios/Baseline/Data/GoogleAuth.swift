import Foundation
import AuthenticationServices
import CryptoKit
import Security
import UIKit
import BaselineKit

/// Signs in to Google with the user's own OAuth client (authorization code + PKCE, no client secret)
/// and keeps the tokens in the Keychain. Nothing is sent anywhere except Google.
@MainActor
final class GoogleAuth: NSObject, ASWebAuthenticationPresentationContextProviding {
    struct Tokens: Codable {
        var accessToken: String
        var refreshToken: String?
        var expiry: Date
    }

    enum AuthError: LocalizedError {
        case missingClientID, cancelled, badCallback, stateMismatch
        /// Google no longer accepts the stored grant (revoked, or expired after 7 days for an app left in "Testing").
        case grantRejected(String)
        case server(String)

        var errorDescription: String? {
            switch self {
            case .missingClientID: return "Enter your Google OAuth client ID first."
            case .cancelled: return "Sign-in was cancelled."
            case .badCallback: return "Google did not return an authorization code."
            case .stateMismatch: return "The sign-in response did not match this request."
            case .grantRejected(let message), .server(let message): return message
            }
        }
    }

    private static let keychainService = "baseline.google-health"
    private static let keychainAccount = "tokens"
    private var tokens: Tokens?
    private var refreshTask: Task<String, Error>?
    private var session: ASWebAuthenticationSession?
    /// Bumped on sign-out so a refresh that was already in flight cannot put tokens back.
    private var epoch = 0

    override init() {
        super.init()
        tokens = Self.loadTokens()
    }

    var isConnected: Bool { tokens != nil }

    /// "1234-abc.apps.googleusercontent.com" → "com.googleusercontent.apps.1234-abc", the scheme Google
    /// registers automatically for an iOS-type OAuth client.
    static func redirectScheme(clientID: String) -> String? {
        let suffix = ".apps.googleusercontent.com"
        let trimmed = clientID.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.hasSuffix(suffix), trimmed.count > suffix.count else { return nil }
        return "com.googleusercontent.apps." + trimmed.dropLast(suffix.count)
    }

    // MARK: Sign in / out

    func signIn(clientID rawClientID: String) async throws {
        let clientID = rawClientID.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let scheme = Self.redirectScheme(clientID: clientID) else { throw AuthError.missingClientID }
        let redirect = "\(scheme):/oauth2redirect"
        let verifier = Self.randomURLSafe(bytes: 32)
        let challenge = Data(SHA256.hash(data: Data(verifier.utf8))).base64URLEncoded
        let state = Self.randomURLSafe(bytes: 16)

        var components = URLComponents(url: GoogleHealth.authorizationEndpoint, resolvingAgainstBaseURL: false)!
        components.queryItems = [
            URLQueryItem(name: "client_id", value: clientID),
            URLQueryItem(name: "redirect_uri", value: redirect),
            URLQueryItem(name: "response_type", value: "code"),
            URLQueryItem(name: "scope", value: GoogleHealth.scopes.joined(separator: " ")),
            URLQueryItem(name: "code_challenge", value: challenge),
            URLQueryItem(name: "code_challenge_method", value: "S256"),
            URLQueryItem(name: "state", value: state),
            // Ask for a refresh token every time, so reconnecting always leaves a working session.
            URLQueryItem(name: "access_type", value: "offline"),
            URLQueryItem(name: "prompt", value: "consent"),
        ]

        let callback = try await authenticate(url: components.url!, scheme: scheme)
        let items = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems ?? []
        if let error = items.first(where: { $0.name == "error" })?.value { throw AuthError.server("Google refused the sign-in: \(error)") }
        guard items.first(where: { $0.name == "state" })?.value == state else { throw AuthError.stateMismatch }
        guard let code = items.first(where: { $0.name == "code" })?.value else { throw AuthError.badCallback }

        let fresh = try await Self.tokenRequest([
            "grant_type": "authorization_code",
            "code": code,
            "client_id": clientID,
            "redirect_uri": redirect,
            "code_verifier": verifier,
        ], keeping: nil)
        tokens = fresh
        Self.saveTokens(fresh)
    }

    func signOut() {
        epoch += 1
        tokens = nil
        refreshTask?.cancel()
        refreshTask = nil
        Self.deleteTokens()
    }

    /// A valid access token, refreshing first when it is about to expire or `forceRefresh` is set.
    func accessToken(clientID: String, forceRefresh: Bool) async throws -> String {
        guard let current = tokens else { throw GoogleHealthError.unauthorized }
        if !forceRefresh, current.expiry.timeIntervalSinceNow > 60 { return current.accessToken }
        if let refreshTask { return try await refreshTask.value }
        guard let refreshToken = current.refreshToken else { throw GoogleHealthError.unauthorized }

        let startedIn = epoch
        let task = Task<String, Error> { [weak self] in
            do {
                let fresh = try await Self.tokenRequest([
                    "grant_type": "refresh_token",
                    "refresh_token": refreshToken,
                    "client_id": clientID.trimmingCharacters(in: .whitespacesAndNewlines),
                ], keeping: refreshToken)
                guard let self, self.epoch == startedIn else { throw GoogleHealthError.unauthorized }
                self.tokens = fresh
                Self.saveTokens(fresh)
                return fresh.accessToken
            } catch AuthError.grantRejected {
                // Only a rejected grant means "sign in again"; a network blip or a Google outage does not.
                throw GoogleHealthError.unauthorized
            }
        }
        refreshTask = task
        defer { refreshTask = nil }
        return try await task.value
    }

    // MARK: Plumbing

    private func authenticate(url: URL, scheme: String) async throws -> URL {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<URL, Error>) in
            // The session may report failure both from start() and through its handler; answer only once.
            var answered = false
            func finish(_ result: Result<URL, Error>) {
                guard !answered else { return }
                answered = true
                continuation.resume(with: result)
            }
            let session = ASWebAuthenticationSession(url: url, callbackURLScheme: scheme) { callback, error in
                DispatchQueue.main.async {
                    if let callback {
                        finish(.success(callback))
                    } else if let error = error as? ASWebAuthenticationSessionError, error.code == .canceledLogin {
                        finish(.failure(AuthError.cancelled))
                    } else {
                        finish(.failure(error ?? AuthError.badCallback))
                    }
                }
            }
            session.presentationContextProvider = self
            session.prefersEphemeralWebBrowserSession = false
            self.session = session
            if !session.start() {
                finish(.failure(AuthError.server("Could not open the Google sign-in page.")))
            }
        }
    }

    nonisolated func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        MainActor.assumeIsolated {
            let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            return scenes.flatMap(\.windows).first(where: \.isKeyWindow) ?? ASPresentationAnchor()
        }
    }

    private static func tokenRequest(_ form: [String: String], keeping oldRefreshToken: String?) async throws -> Tokens {
        struct Response: Decodable {
            var access_token: String?
            var refresh_token: String?
            var expires_in: Double?
            var error: String?
            var error_description: String?
        }
        var request = URLRequest(url: GoogleHealth.tokenEndpoint)
        request.httpMethod = "POST"
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        request.httpBody = form
            .map { "\($0.key)=\($0.value.addingPercentEncoding(withAllowedCharacters: allowed) ?? "")" }
            .joined(separator: "&")
            .data(using: .utf8)

        let (data, _) = try await URLSession.shared.data(for: request)
        let response = try JSONDecoder().decode(Response.self, from: data)
        guard let access = response.access_token else {
            let message = response.error_description ?? response.error ?? "Google did not issue a token."
            if response.error == "invalid_grant" || response.error == "invalid_client" { throw AuthError.grantRejected(message) }
            throw AuthError.server(message)
        }
        return Tokens(accessToken: access,
                      refreshToken: response.refresh_token ?? oldRefreshToken,
                      expiry: Date().addingTimeInterval(response.expires_in ?? 3600))
    }

    private static func randomURLSafe(bytes count: Int) -> String {
        var bytes = [UInt8](repeating: 0, count: count)
        _ = SecRandomCopyBytes(kSecRandomDefault, count, &bytes)
        return Data(bytes).base64URLEncoded
    }

    // MARK: Keychain

    private static var keychainQuery: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: keychainService,
         kSecAttrAccount as String: keychainAccount]
    }

    private static func loadTokens() -> Tokens? {
        var query = keychainQuery
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return nil }
        return try? JSONDecoder().decode(Tokens.self, from: data)
    }

    private static func saveTokens(_ tokens: Tokens) {
        guard let data = try? JSONEncoder().encode(tokens) else { return }
        SecItemDelete(keychainQuery as CFDictionary)
        var attributes = keychainQuery
        attributes[kSecValueData as String] = data
        attributes[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        SecItemAdd(attributes as CFDictionary, nil)
    }

    private static func deleteTokens() {
        SecItemDelete(keychainQuery as CFDictionary)
    }
}

private extension Data {
    var base64URLEncoded: String {
        base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}
