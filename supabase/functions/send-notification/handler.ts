// Request handler for the send-notification edge function.
// Kept free of Deno globals so it can be unit tested under Node (see tests/).

export const FROM = "HomeBaked <notifications@homebaked.com.au>";

type Deps = { apiKey: string; fetchImpl?: typeof fetch };

export function createHandler({ apiKey, fetchImpl = fetch }: Deps) {
  return async (req: Request): Promise<Response> => {
    const { to, subject, html } = await req.json();

    const res = await fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ from: FROM, to, subject, html }),
    });

    const data = await res.json();
    return new Response(JSON.stringify(data), {
      headers: { "Content-Type": "application/json" },
    });
  };
}
