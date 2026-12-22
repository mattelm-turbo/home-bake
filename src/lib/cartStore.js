// Keeps the order (cart) through a refresh, and the item a signed-out buyer tapped "Add" on through sign-in.
// Only ids and quantities are stored, on this device; names and prices are read again from the loaded shops.
// Storage can be blocked (private mode); then the cart simply isn't remembered.
const CART = "hb.cart", PENDING = "hb.cartPending";
const read = (store, key) => { try { return JSON.parse(globalThis[store].getItem(key) || "null"); } catch { return null; } };
const write = (store, key, v) => { try { if (v) globalThis[store].setItem(key, JSON.stringify(v)); else globalThis[store].removeItem(key); } catch { /* storage blocked */ } };

// The saved cart belongs to one account: another person signing in on this device doesn't get it.
export const saveCart = (uid, cart) => write("localStorage", CART, cart.length ? { uid, lines: cart.map(c => ({ s: c.seller.id, i: c.item.id, q: c.qty })) } : null);
export const readCart = uid => { const v = read("localStorage", CART); return v?.uid === uid && Array.isArray(v.lines) ? v.lines : []; };

// sessionStorage: survives the trip to Google and back in this tab only.
export const savePending = (seller, item) => write("sessionStorage", PENDING, { s: seller.id, i: item.id });
export const clearPending = () => write("sessionStorage", PENDING, null);
export const takePending = () => { const v = read("sessionStorage", PENDING); clearPending(); return v?.s && v?.i ? v : null; };

// Saved lines -> cart lines using the shops as they are now. Items no longer on a menu are left out.
export function rebuildCart(lines, sellers) {
  return lines.flatMap(l => {
    const seller = sellers.find(x => x.id === l.s), item = seller?.menu.find(m => m.id === l.i);
    return item && Number.isInteger(l.q) && l.q >= 1 && l.q <= 99 ? [{ seller, item, qty: l.q }] : [];
  });
}
export function addLine(cart, seller, item) {
  const i = cart.findIndex(c => c.item.id === item.id);
  return i > -1 ? cart.map((c, n) => (n === i ? { ...c, qty: c.qty + 1 } : c)) : [...cart, { seller, item, qty: 1 }];
}
