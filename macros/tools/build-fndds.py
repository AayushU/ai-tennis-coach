#!/usr/bin/env python3
# Build macros/data/fndds.json, the bundled "prepared foods" database.
#
# Source: USDA Food and Nutrient Database for Dietary Studies (FNDDS), as
# published by the USDA Agricultural Research Service in FoodData Central under
# the data type "Survey (FNDDS)". US Government work, public domain. These are
# the ~5,400 "as eaten" foods and mixed dishes (sandwiches, pizza, burritos,
# fast-food and restaurant items, casseroles, coffee drinks ...) that USDA uses
# to code what people report eating in the What We Eat in America survey, so
# they complement the mostly single-ingredient SR28 foods in usda.json.
#
# The CSV download used for the bundled file:
#   https://fdc.nal.usda.gov/fdc-datasets/FoodData_Central_survey_food_csv_2024-10-31.zip
#
# Usage (stdlib only; <csv-dir> is the directory the zip extracts to):
#   python3 build-fndds.py <csv-dir> <out.json>
#
# Files read from <csv-dir>: food.csv, survey_fndds_food.csv, nutrient.csv,
# food_nutrient.csv, food_portion.csv, wweia_food_category.csv.
#
# Output: the same schema as usda.json (see build-usda.py), values per 100 g:
#   {"source": "...",
#    "nutrients": [app nutrient ids, in the same column order as usda.json],
#    "groups": {"3602": "Pizza", ...},      # WWEIA food category -> description
#    "common": N,                           # every FNDDS food is a survey food
#    "foods": [["f" + foodCode, name, categoryCode, [n0, n1, ...],
#               [[portionLabel, grams], ...]], ...]}
#
# Ids are the 8-digit FNDDS food code with an "f" prefix so that they can never
# collide with the 5-digit SR28 NDB numbers. Foods are ordered by food code.
#
# Differences from usda.json worth knowing:
#   * FNDDS has no manganese or pantothenic acid (b5) values: those two columns
#     are always null.
#   * "folate" is Folate, DFE (mcg dietary folate equivalents), the unit the
#     400 mcg daily value is defined in.
#   * Up to MAX_PORTIONS household measures per food (usda.json has at most 2).
#     The first one is USDA's own default amount for the food where a measure
#     with that weight exists.
#
# Left out:
#   * baby foods, infant formula and human milk (WWEIA categories 9002-9602);
#   * the "... as ingredient ..." / "... for use with vegetables" / "... for
#     use on a sandwich" codes, which exist only to adjust survey recipes;
#   * foods without energy/protein/fat/carbohydrate values.

import csv
import json
import os
import re
import sys

SOURCE = ("USDA Food and Nutrient Database for Dietary Studies (FNDDS) 2021-2023, "
          "FoodData Central Survey Foods, October 2024 (public domain)")

# (app nutrient id, FDC nutrient number, unit in nutrient.csv, decimals kept).
# Same ids and order as NUTRIENTS in build-usda.py. Units as used by the app:
# g for macros/water, mg for minerals and most vitamins, mcg for selenium,
# vitA (RAE), vitD, vitK, b12 and folate (DFE). None = not in FNDDS.
NUTRIENTS = [
    ("kcal", "208", "KCAL", 0),         # Energy
    ("protein", "203", "G", 2),         # Protein
    ("fat", "204", "G", 2),             # Total lipid (fat)
    ("carbs", "205", "G", 2),           # Carbohydrate, by difference
    ("fiber", "291", "G", 1),           # Fiber, total dietary
    ("sugars", "269", "G", 2),          # Total Sugars
    ("satFat", "606", "G", 2),          # Fatty acids, total saturated
    ("monoFat", "645", "G", 2),         # Fatty acids, total monounsaturated
    ("polyFat", "646", "G", 2),         # Fatty acids, total polyunsaturated
    ("cholesterol", "601", "MG", 0),    # Cholesterol
    ("sodium", "307", "MG", 0),         # Sodium, Na
    ("potassium", "306", "MG", 0),      # Potassium, K
    ("calcium", "301", "MG", 0),        # Calcium, Ca
    ("iron", "303", "MG", 2),           # Iron, Fe
    ("magnesium", "304", "MG", 0),      # Magnesium, Mg
    ("phosphorus", "305", "MG", 0),     # Phosphorus, P
    ("zinc", "309", "MG", 2),           # Zinc, Zn
    ("copper", "312", "MG", 3),         # Copper, Cu
    ("manganese", None, None, 0),       # not in FNDDS
    ("selenium", "317", "UG", 1),       # Selenium, Se
    ("vitA", "320", "UG", 0),           # Vitamin A, RAE
    ("vitC", "401", "MG", 1),           # Vitamin C, total ascorbic acid
    ("vitD", "328", "UG", 1),           # Vitamin D (D2 + D3), mcg
    ("vitE", "323", "MG", 2),           # Vitamin E (alpha-tocopherol)
    ("vitK", "430", "UG", 1),           # Vitamin K (phylloquinone)
    ("b1", "404", "MG", 3),             # Thiamin
    ("b2", "405", "MG", 3),             # Riboflavin
    ("b3", "406", "MG", 3),             # Niacin
    ("b5", None, None, 0),              # not in FNDDS
    ("b6", "415", "MG", 3),             # Vitamin B-6
    ("b12", "418", "UG", 2),            # Vitamin B-12
    ("folate", "435", "UG", 0),         # Folate, DFE
    ("choline", "421", "MG", 1),        # Choline, total
    ("water", "255", "G", 1),           # Water
]

REQUIRED = ("kcal", "protein", "fat", "carbs")

# WWEIA categories left out: baby food, baby juice/water, formula, human milk.
EXCLUDED_CATEGORIES = {
    "9002", "9004", "9006", "9007", "9008", "9010", "9012",
    "9202", "9204", "9402", "9404", "9602",
}

# Recipe-adjustment codes that are not foods anybody eats on their own.
EXCLUDED_NAME = re.compile(r"\bas ingredient\b|\bfor use (?:with|on)\b", re.I)

MAX_PORTIONS = 6

# Not measures of the food itself: the amount assumed when a survey respondent
# gave none, and the amounts assumed when the food is an addition to another one
# ("Guideline amount per fl oz of beverage").
SKIP_PORTION = re.compile(r"^quantity not specified\b|\bguideline amount\b", re.I)

# Measures that are rarely what somebody wants to log; they are kept only when
# there is room left: inch-based ones, raw-to-cooked yields, plain ounces (the
# app always offers g and oz), and the with-ice / unspecified fluid ounces that
# sit next to "1 fl oz (no ice)".
LOW_PRIORITY_PORTION = re.compile(
    r"\binch\b|\byields?\b|^1 oz\b|\(with ice\)|\(NFS\)|\bany size\b", re.I)


def read_csv(directory, name, columns):
    """Yield one dict per row of <directory>/<name>, checking the header."""
    path = os.path.join(directory, name)
    with open(path, encoding="utf-8-sig", newline="") as f:
        reader = csv.DictReader(f)
        missing = [c for c in columns if c not in (reader.fieldnames or [])]
        if missing:
            raise SystemExit("%s: missing column(s) %s" % (path, ", ".join(missing)))
        for row in reader:
            yield row


def number(text, decimals=3):
    """'' -> None; otherwise a number rounded to `decimals`, int if whole."""
    if text is None or text.strip() == "":
        return None
    value = round(float(text), decimals)
    if value == int(value):
        return int(value)
    return value


def clean_text(text):
    text = re.sub(r"\s+", " ", text).strip()
    return re.sub(r"\s+,", ",", text)


def clean_portion_label(text):
    text = clean_text(text)
    text = re.sub(r",(\s*,)+", ",", text)
    text = re.sub(r",\s*\(", " (", text)
    text = re.sub(r"\(\s+", "(", text)
    text = re.sub(r"\s+\)", ")", text)
    text = re.sub(r"(?<![\d.])\.(\d)", r"0.\1", text)   # ".25 cup" -> "0.25 cup"
    return text.strip(" ,")


def nutrient_numbers(directory):
    """Map every way food_nutrient.csv may name a nutrient to its FDC number.

    In the Survey (FNDDS) download food_nutrient.nutrient_id holds the nutrient
    *number* ("208" = energy), while other FoodData Central downloads use the
    nutrient.csv row id ("1008"). Both are accepted; the two ranges do not
    overlap, which is checked here.
    """
    wanted = {nbr: (key, unit) for key, nbr, unit, _ in NUTRIENTS if nbr}
    by_key = {}
    ids, numbers = set(), set()
    for row in read_csv(directory, "nutrient.csv", ["id", "name", "unit_name", "nutrient_nbr"]):
        nbr = row["nutrient_nbr"].strip()
        ids.add(row["id"].strip())
        if nbr:
            numbers.add(nbr)
        if nbr in wanted:
            key, unit = wanted[nbr]
            if row["unit_name"].strip().upper() != unit:
                raise SystemExit("nutrient %s (%s): expected unit %s, found %s"
                                 % (nbr, row["name"], unit, row["unit_name"]))
            by_key[row["id"].strip()] = nbr
            by_key[nbr] = nbr
            del wanted[nbr]
    if wanted:
        raise SystemExit("nutrient.csv has no nutrient number(s) %s" % ", ".join(sorted(wanted)))
    clash = (ids & numbers) & set(by_key)
    if clash:
        raise SystemExit("ambiguous nutrient id/number: %s" % ", ".join(sorted(clash)))
    return by_key


def portions(rows):
    """Pick up to MAX_PORTIONS [label, grams] measures from food_portion rows."""
    rows = sorted(rows, key=lambda r: (int(r["seq_num"] or 0), int(r["id"])))
    default_grams = None    # USDA's assumed amount when the quantity is unknown
    candidates = []
    seen = set()
    for row in rows:
        label = clean_portion_label(row["portion_description"])
        grams = number(row["gram_weight"], 1)
        if label.lower() == "quantity not specified":
            if grams and grams > 0:
                default_grams = grams
            continue
        if not label or not grams or grams <= 0 or SKIP_PORTION.search(label):
            continue
        if label.lower() in seen:       # the app treats labels case-insensitively
            continue
        seen.add(label.lower())
        candidates.append([label, grams])

    low = [p for p in candidates if LOW_PRIORITY_PORTION.search(p[0])]
    out = [p for p in candidates if not LOW_PRIORITY_PORTION.search(p[0])]
    ranked = out + low
    out = ranked[:MAX_PORTIONS]
    # A cup is the one measure that suits nearly every food: do not let a long
    # list of piece sizes ("1 shoestring", "1 waffle", ...) crowd it out.
    cups = [p for p in ranked if p[0].lower().startswith("1 cup")]
    if cups and not any(p in out for p in cups):
        out[-1] = cups[0]
    # The app preselects the first measure: make it USDA's default amount.
    for k, portion in enumerate(out):
        if portion[1] == default_grams:
            out.insert(0, out.pop(k))
            break
    return out


def build(directory):
    by_number = nutrient_numbers(directory)
    column = {nbr: i for i, (_, nbr, _, _) in enumerate(NUTRIENTS) if nbr}
    decimals = [d for _, _, _, d in NUTRIENTS]

    categories = {}
    for row in read_csv(directory, "wweia_food_category.csv",
                        ["wweia_food_category", "wweia_food_category_description"]):
        categories[row["wweia_food_category"].strip()] = clean_text(
            row["wweia_food_category_description"])

    survey = {}
    for row in read_csv(directory, "survey_fndds_food.csv",
                        ["fdc_id", "food_code", "wweia_category_number"]):
        code = row["food_code"].strip()
        if not re.fullmatch(r"\d{8}", code):
            raise SystemExit("unexpected food code %r" % code)
        survey[row["fdc_id"]] = (code, row["wweia_category_number"].strip())

    names = {}
    for row in read_csv(directory, "food.csv", ["fdc_id", "data_type", "description"]):
        if row["data_type"] == "survey_fndds_food":
            names[row["fdc_id"]] = clean_text(row["description"])

    values = {}
    for row in read_csv(directory, "food_nutrient.csv", ["fdc_id", "nutrient_id", "amount"]):
        nbr = by_number.get(row["nutrient_id"].strip())
        if nbr is None:
            continue
        i = column[nbr]
        amount = number(row["amount"], decimals[i])
        if amount is not None and amount < 0:
            raise SystemExit("negative amount for food %s nutrient %s" % (row["fdc_id"], nbr))
        cells = values.setdefault(row["fdc_id"], [None] * len(NUTRIENTS))
        if cells[i] is not None and cells[i] != amount:
            raise SystemExit("two values for food %s nutrient %s" % (row["fdc_id"], nbr))
        cells[i] = amount

    portion_rows = {}
    for row in read_csv(directory, "food_portion.csv",
                        ["id", "fdc_id", "seq_num", "portion_description", "gram_weight"]):
        portion_rows.setdefault(row["fdc_id"], []).append(row)

    required = [i for i, (key, _, _, _) in enumerate(NUTRIENTS) if key in REQUIRED]
    dropped = {"category": 0, "ingredient": 0, "no nutrients": 0}
    foods = []
    seen_codes = set()
    for fdc_id, name in names.items():
        if fdc_id not in survey:
            raise SystemExit("no survey_fndds_food row for fdc_id %s" % fdc_id)
        code, category = survey[fdc_id]
        if code in seen_codes:
            raise SystemExit("food code %s appears twice" % code)
        seen_codes.add(code)
        if category in EXCLUDED_CATEGORIES:
            dropped["category"] += 1
            continue
        if category not in categories:
            raise SystemExit("unknown WWEIA category %s for %s" % (category, code))
        if EXCLUDED_NAME.search(name):
            dropped["ingredient"] += 1
            continue
        cells = values.get(fdc_id)
        if cells is None or any(cells[i] is None for i in required):
            dropped["no nutrients"] += 1
            continue
        cells = list(cells)
        while cells and cells[-1] is None:
            cells.pop()
        foods.append(["f" + code, name, category, cells, portions(portion_rows.get(fdc_id, []))])

    foods.sort(key=lambda food: food[0])
    used = {food[2] for food in foods}
    data = {
        "source": SOURCE,
        "nutrients": [key for key, _, _, _ in NUTRIENTS],
        "groups": {code: name for code, name in sorted(categories.items()) if code in used},
        "common": len(foods),
        "foods": foods,
    }
    return data, dropped


def main(argv):
    if len(argv) != 3:
        raise SystemExit("usage: build-fndds.py <csv-dir> <out.json>")
    data, dropped = build(argv[1])
    text = json.dumps(data, separators=(",", ":"), ensure_ascii=True, allow_nan=False)
    with open(argv[2], "w", encoding="ascii", newline="") as f:
        f.write(text)
    print("%d foods in %d categories, %d bytes -> %s"
          % (len(data["foods"]), len(data["groups"]), len(text), argv[2]))
    print("left out: %d baby food/formula/human milk, %d recipe-ingredient codes, "
          "%d without nutrient values"
          % (dropped["category"], dropped["ingredient"], dropped["no nutrients"]))


if __name__ == "__main__":
    main(sys.argv)
