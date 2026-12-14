import { describe, expect, test } from "vitest";
import { deliveryBadge, feeOf, inRange, kmTo, outOfRangeMessage, parseFee, radiusOf } from "./delivery.js";
import { cartSummary } from "./orders.js";

const money = n => `$${Number(n).toFixed(2)}`;
const perth = { name: "Perth", lat: -31.9505, lng: 115.8605 };
const k = { id: "k", name: "Nell's Kitchen", lat: -31.9505 + 0.08, lng: 115.8605, delivery: true };

describe("delivery helpers", () => {
  test("fee defaults to $8.50 and radius to 15 km", () => {
    expect(feeOf({})).toBe(8.5); expect(feeOf({ delivery_fee: "0.00" })).toBe(0); expect(feeOf({ delivery_fee: 6 })).toBe(6);
    expect(radiusOf({})).toBe(15); expect(radiusOf({ delivery_radius_km: 5 })).toBe(5);
  });
  test("parseFee accepts $0 to $30 in 50c steps only", () => {
    expect(parseFee("6.50")).toBe(6.5); expect(parseFee("$0")).toBe(0); expect(parseFee("30")).toBe(30);
    for (const bad of ["", "6.25", "-1", "30.5", "abc"]) expect(parseFee(bad)).toBeNull();
  });
  test("radius: about 8.9 km away is out at 5 km and in at 10 km; unknown location counts as in", () => {
    expect(kmTo(k, perth)).toBeCloseTo(8.9, 0);
    expect(inRange({ ...k, delivery_radius_km: 5 }, perth)).toBe(false);
    expect(inRange({ ...k, delivery_radius_km: 10 }, perth)).toBe(true);
    expect(inRange({ ...k, lat: null }, perth)).toBe(true);
    expect(inRange(k, null)).toBe(true);
  });
  test("badge and message text", () => {
    expect(deliveryBadge({ ...k, delivery_fee: 6, delivery_radius_km: 10 }, perth, money).text).toBe("🚗 Delivery $6.00 · within 10 km");
    expect(deliveryBadge({ ...k, delivery_fee: 0, delivery_radius_km: 10 }, perth, money).text).toBe("🚗 Free delivery · within 10 km");
    expect(deliveryBadge({ ...k, delivery_radius_km: 5 }, perth, money)).toEqual({ out: true, text: "🚗 Doesn't deliver to Perth" });
    expect(outOfRangeMessage({ ...k, delivery_radius_km: 5 }, perth)).toBe("Nell's Kitchen doesn't deliver to Perth (delivers within 5 km). Choose Pickup or remove their items.");
  });
  test("cart charges each kitchen's own fee once", () => {
    const item = (id, price) => ({ id, price });
    const cart = [
      { seller: { id: "a", delivery_fee: 6 }, item: item(1, 5), qty: 2 },
      { seller: { id: "a", delivery_fee: 6 }, item: item(2, 3), qty: 1 },
      { seller: { id: "b", delivery_fee: 0 }, item: item(3, 4), qty: 1 },
    ];
    expect(cartSummary(cart, "delivery")).toMatchObject({ fee: 6, total: 23, splits: true });
    expect(cartSummary(cart, "pickup")).toMatchObject({ fee: 0, total: 17 });
  });
});
