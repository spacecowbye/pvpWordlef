// Random display names for anonymous players: "<word> <animal>", e.g. "Vowelless Pangolin".
// Purely cosmetic. Names aren't unique across the server, only within a room.

export const WORDS = [
    "Vowelless",
    "Misspelled",
    "Overconfident",
    "Backspacing",
    "Grey-Tiled",
    "Consonant",
    "Unhinged",
    "Lexically Mid",
    "Smug",
    "Thesaurus",
    "Typo-Prone",
    "Five-Letter",
    "Autocorrected",
    "Guessing",
    "Silent-E",
    "Unvalidated",
    "Hyphenated",
    "Anagrammed",
    "Rhyming",
    "Off-By-One",
];

export const ANIMALS = [
    "Pangolin",
    "Capybara",
    "Wombat",
    "Axolotl",
    "Platypus",
    "Llama",
    "Sloth",
    "Narwhal",
    "Goose",
    "Hedgehog",
    "Walrus",
    "Quokka",
    "Otter",
    "Raccoon",
    "Badger",
    "Lemur",
    "Ferret",
    "Puffin",
    "Yak",
    "Moose",
];

const pick = (list) => list[Math.floor(Math.random() * list.length)];

export const generateUsername = () => `${pick(WORDS)} ${pick(ANIMALS)}`;

// A fresh name that differs from `taken`, so two players in a room never match
export const generateUsernameExcept = (taken) => {
    let name = generateUsername();
    while (name === taken) name = generateUsername();
    return name;
};
