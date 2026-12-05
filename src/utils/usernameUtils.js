// Random display names for anonymous players: a grand title, sarcastically undercut.
// "<prefix> <title>", e.g. "Discount Shakespeare", "Retired GrammarNazi", "Unhinged Capybara".
// Keep both parts short: the name card shows at most two lines.

export const WORDS = [
    // Sarcastic & Undercutting
    "Self-Proclaimed",
    "Allegedly A",
    "Award-Losing",
    "Vowelless",
    "Overconfident",
    "Semi-Literate",
    "Confidently Wrong",
    "Discount",
    "Off-Brand",
    "Knock-Off",
    "Budget",
    "Bootleg",
    "Wannabe",
    "Part-Time",
    "Freelance",
    "Unpaid",
    "Underpaid",
    "Retired",
    "Former",
    "Honorary",
    "Theoretical",
    "Accidental",
    "Overrated",
    "Underqualified",
    "Unverified",
    "Clearly A",
    "Totally A",
    "Definitely A",
    "World's Okayest",
    "Probably A",

    // Medieval & Noble
    "Exiled",
    "Disgraced",
    "Feudal",
    "Outlawed",
    "Rogue",
    "Ye Olde",
    "Cursed",
    "Jousting",

    // Chaotic Energy
    "Unhinged",
    "Chaotic",
];

export const NOUNS = [
    // Literary & Word Nerds
    "Shakespeare",
    "GrammarNazi",
    "English Teacher",
    "Polymath",
    "Wordsmith",
    "Lexicographer",
    "Linguist",
    "Poet",
    "Scholar",
    "Thesaurus",
    "Dictionary",
    "Spellchecker",
    "Prodigy",
    "Grandmaster",
    "Professor",
    "Oracle",
    "Word Wizard",
    "Vowel Expert",
    "Autocorrect",
    "Scribe",
    "Pedant",

    // Medieval & Royal
    "Prince",
    "Jester",
    "Squire",
    "Knight",
    "Alchemist",
    "Warlock",
    "Bard",
    "Peasant",
    "Monk",
    "Baron",

    // Animals & Chaotic Energy
    "Pangolin",
    "Capybara",
    "Goblin",
    "Gremlin",
    "Raccoon",
    "Platypus",
    "Turnip",
    "Menace",
    "Tryhard",
];

const pick = (list) => list[Math.floor(Math.random() * list.length)];

export const generateUsername = () => {
    const noun = pick(NOUNS);
    // "Clearly A Oracle" -> "Clearly An Oracle"
    const prefix = pick(WORDS).replace(/ A$/, /^[AEIOU]/i.test(noun) ? " An" : " A");
    return `${prefix} ${noun}`;
};

export const generateUsernameExcept = (taken) => {
    let name = generateUsername();
    while (name === taken) name = generateUsername();
    return name;
};