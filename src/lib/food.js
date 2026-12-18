// Food icons (Luxe look, 18 Dec): the database stores an emoji; the app shows a matching SVG.
const MAP = {
  "🍰": ["cake-slice", "Cake slice"], "🧁": ["cupcake", "Cupcake"], "🍪": ["cookie", "Biscuit"],
  "🫙": ["jar", "Jar"], "🍫": ["chocolate", "Chocolate"], "🥐": ["croissant", "Croissant"],
  "🍓": ["strawberry", "Strawberry"], "🍋": ["lemon", "Lemon"], "🍊": ["orange", "Orange"],
  "🎂": ["birthday-cake", "Birthday cake"], "🍯": ["honey", "Honey"], "🥜": ["nuts", "Nuts"],
};
const FALLBACK = ["baked-treat", "Baked treat"];
export const foodIcon = e => `/food/${(MAP[e] || FALLBACK)[0]}.svg`;
export const foodLabel = e => (MAP[e] || FALLBACK)[1];
