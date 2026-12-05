// Random display names for anonymous players: a grand title, sarcastically undercut.
// "<prefix> <title>", e.g. "Discount Shakespeare", "Self-Proclaimed Lexicographer".
// Keep both parts short: the name card shows at most two lines.

export const WORDS = [
    "Self-Proclaimed",
    "Allegedly A",
    "Award-Losing",
    "Vowelless",
    "Overconfident",
    "Semi-Literate",
    "Very Humble",
    "Confidently Wrong",
    "Discount",
    "Off-Brand",
    "Knock-Off",
    "Budget",
    "Bootleg",
    "Wannabe",
    "Part-Time",
    "Freelance",
    "Unpaid Intern",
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
    "Lukewarm",
    "Mid",
];

export const NOUNS = [
    "Wordsmith",
    "Genius",
    "Lexicographer",
    "Linguist",
    "Poet",
    "Scholar",
    "Mastermind",
    "Thesaurus",
    "Dictionary",
    "Spellchecker",
    "Prodigy",
    "Grandmaster",
    "Bookworm",
    "Professor",
    "Philosopher",
    "Oracle",
    "Legend",
    "Mind Reader",
    "Word Wizard",
    "Vowel Expert",
    "Strategist",
    "Champion",
    "Prophet",
    "Intellectual",
    "Polymath",
    "Know-It-All",
    "Shakespeare",
    "English Teacher",
    "Crossword Champ",
    "Spelling Bee Winner",
    "Autocorrect",
    "Word Nerd",
];

const pick = (list) => list[Math.floor(Math.random() * list.length)];

export const generateUsername = () => `${pick(WORDS)} ${pick(NOUNS)}`;

export const generateUsernameExcept = (taken) => {
    let name = generateUsername();
    while (name === taken) name = generateUsername();
    return name;
};
