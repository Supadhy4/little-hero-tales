export async function onRequestPost(context) {
  const { request, env } = context;

  try {
    // 1. Daily Rate Limit (3 free generations per IP per day using Workers KV)
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const today = new Date().toISOString().slice(0, 10);
    const kvKey = `gen_limit:${ip}:${today}`;

    if (env.LIMITS_KV) {
      const count = parseInt((await env.LIMITS_KV.get(kvKey)) || "0", 10);
      if (count >= 3) {
        return jsonResponse(
          { error: "You have reached your 3 free previews for today. Please try again tomorrow!" },
          429
        );
      }
      await env.LIMITS_KV.put(kvKey, String(count + 1), { expirationTtl: 86400 });
    }

    // 2. Parse request body from the Storybook Studio
    const body = await request.json();
    const { prompt, images } = body;

    if (!prompt) {
      return jsonResponse({ error: "Missing prompt text." }, 400);
    }

    // Append safety & clean layout guardrails
    const safePrompt = `${prompt} Clean composition, soft pastel storybook style, no text, no words, no letters, no logos, no copyrighted characters.`;

    // 3. Choose model: FLUX.2 klein (when photo is supplied) or FLUX.1 schnell (text-only)
    let result;
    if (Array.isArray(images) && images.length > 0) {
      // @cf/black-forest-labs/flux-2-klein-4b supports image editing + reference photos
      result = await env.AI.run("@cf/black-forest-labs/flux-2-klein-4b", {
        prompt: safePrompt,
        image: images[0], // base64 string of the uploaded photo
      });
    } else {
      // @cf/black-forest-labs/flux-1-schnell for fast text-to-image
      result = await env.AI.run("@cf/black-forest-labs/flux-1-schnell", {
        prompt: safePrompt,
        steps: 4,
      });
    }

    // 4. Normalize response to a data URL
    const base64Image = result?.image || (typeof result === "string" ? result : null);
    if (!base64Image) {
      return jsonResponse(
        { error: "The illustration could not be generated right now. Please try a different photo or prompt." },
        502
      );
    }

    return jsonResponse({
      image: `data:image/png;base64,${base64Image}`,
    });
  } catch (err) {
    const msg = String(err?.message || err);
    if (msg.toLowerCase().includes("safety") || msg.toLowerCase().includes("nsfw")) {
      return jsonResponse(
        { error: "The safety filter blocked this request. Please try a different photo or description." },
        400
      );
    }
    if (msg.toLowerCase().includes("limit") || msg.toLowerCase().includes("quota")) {
      return jsonResponse(
        { error: "Today's free AI capacity has been used up. Please try again tomorrow!" },
        429
      );
    }
    return jsonResponse({ error: "Generation failed. Please try again shortly." }, 500);
  }
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}