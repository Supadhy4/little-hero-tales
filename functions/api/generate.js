export async function onRequestPost(context) {
  const { request, env } = context;

  try {
    // 1. Check daily limit FIRST (do NOT increment yet!)
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const today = new Date().toISOString().slice(0, 10);
    const kvKey = `gen_limit:${ip}:${today}`;
    let currentCount = 0;

    if (env.LIMITS_KV) {
      currentCount = parseInt((await env.LIMITS_KV.get(kvKey)) || "0", 10);
      if (currentCount >= 3) {
        return jsonResponse(
          { error: "You have reached your 3 free previews for today. Please try again tomorrow!" },
          429
        );
      }
    }

    // 2. Parse request body
    const body = await request.json();
    const { prompt, images } = body;

    if (!prompt) {
      return jsonResponse({ error: "Missing prompt text." }, 400);
    }

    const safePrompt = `${prompt} Clean composition, soft pastel storybook style, no text, no words, no letters, no logos, no copyrighted characters.`;

    // 3. Call the right model using the exact schema Cloudflare expects
    let result;
    if (Array.isArray(images) && images.length > 0) {
      // Convert base64 string to binary Blob for flux-2-klein-4b multipart input
      const binaryStr = atob(images[0]);
      const bytes = new Uint8Array(binaryStr.length);
      for (let i = 0; i < binaryStr.length; i++) {
        bytes[i] = binaryStr.charCodeAt(i);
      }
      const imageBlob = new Blob([bytes], { type: "image/png" });

      const form = new FormData();
      form.append("prompt", safePrompt);
      form.append("input_image_0", imageBlob, "photo.png");
      form.append("width", "1024");
      form.append("height", "1024");

      const formResponse = new Response(form);
      result = await env.AI.run("@cf/black-forest-labs/flux-2-klein-4b", {
        multipart: {
          body: formResponse.body,
          contentType: formResponse.headers.get("content-type"),
        },
      });
    } else {
      // Text-only uses JSON input
      result = await env.AI.run("@cf/black-forest-labs/flux-1-schnell", {
        prompt: safePrompt,
        steps: 4,
      });
    }

    // 4. Verify an image was actually returned
    const base64Image = result?.image || (typeof result === "string" ? result : null);
    if (!base64Image) {
      return jsonResponse(
        { error: "The model returned no image. Please try a different photo or prompt." },
        502
      );
    }

    // 5. Increment the daily KV counter ONLY after a successful generation
    if (env.LIMITS_KV) {
      await env.LIMITS_KV.put(kvKey, String(currentCount + 1), { expirationTtl: 86400 });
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
    // Include the real error detail so we can spot any binding or model issue immediately
    return jsonResponse({ error: `Generation failed: ${msg}` }, 500);
  }
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
