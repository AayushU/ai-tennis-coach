#!/usr/bin/env python3
# Build macros/data/usda.json, the bundled "common foods" database.
#
# Source: USDA National Nutrient Database for Standard Reference, Release 28
# (SR28), published by the USDA Agricultural Research Service. US Government
# work, public domain. The original caret-delimited ASCII files (ABBREV.txt,
# FOOD_DES.txt) were obtained from the `fda-nutrient-database` npm package,
# which redistributes them unmodified under package/data/.
#
# Usage (stdlib only):
#   python3 build-usda.py <ABBREV.txt> <FOOD_DES.txt> <out.json>
#
# Output (compact JSON, all values per 100 g edible portion):
#   {"source": "...",
#    "nutrients": [app nutrient ids, in column order],
#    "groups": {"0100": "Dairy and Egg Products", ...},
#    "common": N,   # the first N foods are USDA "survey" foods, see below
#    "foods": [[ndbNo, name, groupCode, [n0, n1, ...], [[label, grams], ...]], ...]}
#
# Nutrient arrays line up with "nutrients"; missing values are null and
# trailing nulls are trimmed. Foods are ordered: FNDDS survey foods first (the
# FOOD_DES "Survey" flag marks the ~3,000 foods USDA uses to code what people
# actually report eating, which makes it a good "commonly eaten" prior for
# search ranking), then everything else; by NDB number within each block.

import json
import re
import sys

SOURCE = ("USDA National Nutrient Database for Standard Reference, "
          "Release 28 (public domain)")

# ABBREV.txt column order (SR28 documentation, "Abbreviated file", 53 fields).
ABBREV_COLUMNS = [
    "ndbNo", "shortDescription", "water", "calories", "protein", "fat", "ash",
    "carbohydrate", "fiber", "sugar", "calcium", "iron", "magnesium",
    "phosphorus", "potassium", "sodium", "zinc", "copper", "manganese",
    "selenium", "vitaminC", "thiamin", "riboflavin", "niacin", "pantoAcid",
    "vitaminB6", "folateTotal", "folicAcid", "foodFolate", "folateDFE",
    "choline", "vitaminB12", "vitaminAIU", "vitaminARAE", "retinol",
    "alphaCarot", "betaCarot", "betaCrypt", "lycopene", "luteinZeazanthin",
    "vitaminE", "vitaminDMCG", "vitaminDIU", "vitaminK", "saturatedFat",
    "monoFat", "polyFat", "cholesterol", "gmWt1", "gmWtDesc1", "gmWt2",
    "gmWtDesc2", "refusePct",
]

# FOOD_DES.txt column order (14 fields); only the first few are used.
FOOD_DES_COLUMNS = [
    "ndbNo", "foodGroupCode", "longDescription", "shortDescription",
    "commonName", "manufacturer", "survey", "refuseDescription", "refuse",
    "scientificName", "nFactor", "proFactor", "fatFactor", "choFactor",
]

# (app nutrient id, ABBREV column). Per 100 g; units as used by the app:
# g for macros/water, mg for minerals and most vitamins, mcg for selenium,
# vitA (RAE), vitD, vitK, b12 and folate (total).
NUTRIENTS = [
    ("kcal", "calories"),
    ("protein", "protein"),
    ("fat", "fat"),
    ("carbs", "carbohydrate"),
    ("fiber", "fiber"),
    ("sugars", "sugar"),
    ("satFat", "saturatedFat"),
    ("monoFat", "monoFat"),
    ("polyFat", "polyFat"),
    ("cholesterol", "cholesterol"),
    ("sodium", "sodium"),
    ("potassium", "potassium"),
    ("calcium", "calcium"),
    ("iron", "iron"),
    ("magnesium", "magnesium"),
    ("phosphorus", "phosphorus"),
    ("zinc", "zinc"),
    ("copper", "copper"),
    ("manganese", "manganese"),
    ("selenium", "selenium"),
    ("vitA", "vitaminARAE"),
    ("vitC", "vitaminC"),
    ("vitD", "vitaminDMCG"),
    ("vitE", "vitaminE"),
    ("vitK", "vitaminK"),
    ("b1", "thiamin"),
    ("b2", "riboflavin"),
    ("b3", "niacin"),
    ("b5", "pantoAcid"),
    ("b6", "vitaminB6"),
    ("b12", "vitaminB12"),
    ("folate", "folateTotal"),
    ("choline", "choline"),
    ("water", "water"),
]

GROUPS = {
    "0100": "Dairy and Egg Products",
    "0200": "Spices and Herbs",
    "0300": "Baby Foods",
    "0400": "Fats and Oils",
    "0500": "Poultry Products",
    "0600": "Soups, Sauces, and Gravies",
    "0700": "Sausages and Luncheon Meats",
    "0800": "Breakfast Cereals",
    "0900": "Fruits and Fruit Juices",
    "1000": "Pork Products",
    "1100": "Vegetables and Vegetable Products",
    "1200": "Nut and Seed Products",
    "1300": "Beef Products",
    "1400": "Beverages",
    "1500": "Finfish and Shellfish Products",
    "1600": "Legumes and Legume Products",
    "1700": "Lamb, Veal, and Game Products",
    "1800": "Baked Products",
    "1900": "Sweets",
    "2000": "Cereal Grains and Pasta",
    "2100": "Fast Foods",
    "2200": "Meals, Entrees, and Side Dishes",
    "2500": "Snacks",
    "3500": "American Indian/Alaska Native Foods",
    "3600": "Restaurant Foods",
}

EXCLUDED_GROUPS = {"0300", "3500"}


def read_table(path, columns):
    """Yield one dict per row of an SR28 ASCII file (^ delimited, ~text~)."""
    with open(path, encoding="cp1252", newline="") as f:
        for lineno, line in enumerate(f, 1):
            line = line.rstrip("\r\n")
            if not line:
                continue
            cells = line.split("^")
            if len(cells) != len(columns):
                raise SystemExit("%s:%d: expected %d fields, found %d"
                                 % (path, lineno, len(columns), len(cells)))
            row = {}
            for key, cell in zip(columns, cells):
                if len(cell) >= 2 and cell[0] == "~" and cell[-1] == "~":
                    cell = cell[1:-1]
                row[key] = cell.strip()
            yield row


def number(text):
    """'' -> None; otherwise a number rounded to 3 decimals, int if whole."""
    if text == "":
        return None
    value = round(float(text), 3)
    if value == int(value):
        return int(value)
    return value


def clean_text(text):
    return re.sub(r"\s+", " ", text).strip()


def clean_portion_label(text):
    text = clean_text(text)
    text = re.sub(r"\s+,", ",", text)          # "1 slice , thin" -> "1 slice, thin"
    text = re.sub(r",(\s*,)+", ",", text)      # "1 slice, , 3\"" -> "1 slice, 3\""
    text = re.sub(r",\s*\(", " (", text)       # "1 cup, (1 NLEA serving)" -> "1 cup (1 NLEA serving)"
    text = re.sub(r"\(\s+", "(", text)
    text = re.sub(r"\s+\)", ")", text)
    text = re.sub(r"(?<![\d.])\.(\d)", r"0.\1", text)   # ".25 cup" -> "0.25 cup"
    return text.strip(" ,")


def portions(row):
    out = []
    for grams_key, label_key in (("gmWt1", "gmWtDesc1"), ("gmWt2", "gmWtDesc2")):
        grams = number(row[grams_key])
        label = clean_portion_label(row[label_key])
        if not grams or grams <= 0 or not label:
            continue
        if [label, grams] not in out:
            out.append([label, grams])
    return out


def build(abbrev_path, food_des_path):
    descriptions = {}
    for row in read_table(food_des_path, FOOD_DES_COLUMNS):
        descriptions[row["ndbNo"]] = row

    foods = []
    for row in read_table(abbrev_path, ABBREV_COLUMNS):
        ndb = row["ndbNo"]
        des = descriptions.get(ndb)
        if des is None:
            raise SystemExit("no FOOD_DES entry for NDB number %s" % ndb)
        group = des["foodGroupCode"]
        if group in EXCLUDED_GROUPS:
            continue
        if group not in GROUPS:
            raise SystemExit("unknown food group %s for %s" % (group, ndb))
        values = [number(row[column]) for _, column in NUTRIENTS]
        while values and values[-1] is None:
            values.pop()
        name = clean_text(des["longDescription"]) or clean_text(row["shortDescription"])
        survey = des["survey"] == "Y"
        foods.append((not survey, ndb, [ndb, name, group, values, portions(row)]))

    foods.sort(key=lambda item: (item[0], item[1]))
    used_groups = {food[2] for _, _, food in foods}
    return {
        "source": SOURCE,
        "nutrients": [key for key, _ in NUTRIENTS],
        "groups": {code: name for code, name in GROUPS.items() if code in used_groups},
        "common": sum(1 for not_survey, _, _ in foods if not not_survey),
        "foods": [food for _, _, food in foods],
    }


def main(argv):
    if len(argv) != 4:
        raise SystemExit("usage: build-usda.py <ABBREV.txt> <FOOD_DES.txt> <out.json>")
    data = build(argv[1], argv[2])
    text = json.dumps(data, separators=(",", ":"), ensure_ascii=True, allow_nan=False)
    with open(argv[3], "w", encoding="ascii", newline="") as f:
        f.write(text)
    print("%d foods (%d survey foods first), %d bytes -> %s"
          % (len(data["foods"]), data["common"], len(text), argv[3]))


if __name__ == "__main__":
    main(sys.argv)
