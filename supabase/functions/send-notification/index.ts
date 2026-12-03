import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createHandler } from "./handler.ts";

serve(createHandler({ apiKey: Deno.env.get("RESEND_API_KEY")! }));
