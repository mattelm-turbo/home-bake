// profiles holds both public seller details and private contact details. The database
// only lets the browser read the public columns of other people's profiles (column
// grants), so never select("*") on profiles: list the columns you need from here.
// Your own private fields (phone, address, email...) come from get_my_profile().

export const PUBLIC_PROFILE_COLUMNS = [
  "id", "name", "handle", "suburb", "state", "bio", "avatar_emoji", "avatar_url",
  "delivery", "pickup", "verified", "created_at", "shop_image_url", "lat", "lng", "cuisine", "shop_hidden", "orders_paused",
  "notice_days", "bake_days", "completed_orders", "delivery_fee", "delivery_radius_km", "delivery_fees", "daily_limit",
].join(",");

// The signed-in user's full profile row (public + private columns), or null.
export async function loadMyProfile(supabase) {
  const { data, error } = await supabase.rpc("get_my_profile").maybeSingle();
  if (error) {
    console.error("[loadMyProfile]", error);
    return null;
  }
  return data ?? null;
}
