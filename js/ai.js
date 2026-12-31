// --- Photo Handling & Gemini AI Meal Estimator ---

let attachedImageBase64 = null;
let attachedImageMime = null;

function handlePhotoSelected(event) {
  const file = event.target.files[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = function(e) {
    const img = new Image();
    img.onload = function() {
      const maxDim = 800;
      let width = img.width;
      let height = img.height;
      if (width > maxDim || height > maxDim) {
        if (width > height) {
          height = Math.round((height * maxDim) / width);
          width = maxDim;
        } else {
          width = Math.round((width * maxDim) / height);
          height = maxDim;
        }
      }
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0, width, height);

      const dataUrl = canvas.toDataURL("image/jpeg", 0.78);
      attachedImageBase64 = dataUrl.split(",")[1];
      attachedImageMime = "image/jpeg";

      document.getElementById("photoFileName").textContent = `Photo ready (${file.name.slice(0, 20)})`;
      document.getElementById("photoPreviewBar").classList.add("visible");
      document.getElementById("photoBtn").classList.add("has-photo");
    };
    img.src = e.target.result;
  };
  reader.readAsDataURL(file);
}

function clearAttachedPhoto() {
  attachedImageBase64 = null;
  attachedImageMime = null;
  document.getElementById("mealPhotoInput").value = "";
  document.getElementById("photoPreviewBar").classList.remove("visible");
  document.getElementById("photoBtn").classList.remove("has-photo");
}

async function estimateWithGemini() {
  const apiKey = (localStorage.getItem(GEMINI_KEY_STORAGE) || "").trim();
  if (!apiKey) {
    document.getElementById("settingsDrawer").classList.add("open");
    document.getElementById("geminiApiKeyInput").focus();
    showToast("Add your Gemini API key above first");
    return;
  }

  const entryNoteInput = document.getElementById("entryNote");
  const calorieInput = document.getElementById("calorieInput");
  const mealText = entryNoteInput.value.trim();

  if (!mealText && !attachedImageBase64) {
    entryNoteInput.focus();
    showToast("Describe a meal or attach a photo first");
    return;
  }

  const btn = document.getElementById("aiEstimateBtn");
  const originalBtnText = btn.textContent;
  btn.disabled = true;
  btn.textContent = "⏳...";

  const parts = [{
    text: `Estimate the total calories for this food/meal using realistic typical portions. Return only JSON with an integer "calories" and a concise 2-to-5 word "short_label".${mealText ? ` Description: "${mealText}"` : " Estimate from the attached meal photo."}`
  }];

  if (attachedImageBase64) {
    parts.push({
      inline_data: {
        mime_type: attachedImageMime,
        data: attachedImageBase64
      }
    });
  }

  const candidateModels = [
    "gemini-3.5-flash-lite",
    "gemini-4-hydrogen"
  ];

  let lastError = "Request failed";

  try {
    for (const model of candidateModels) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 8000);

      try {
        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
        const response = await fetch(endpoint, {
          method: "POST",
          signal: controller.signal,
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": apiKey
          },
          body: JSON.stringify({
            contents: [{ parts }],
            generationConfig: {
              responseMimeType: "application/json",
              responseSchema: {
                type: "OBJECT",
                properties: {
                  calories: { type: "INTEGER" },
                  short_label: { type: "STRING" }
                },
                required: ["calories", "short_label"]
              }
            }
          })
        });

        clearTimeout(timeoutId);

        if (!response.ok) {
          const errJson = await response.json().catch(() => ({}));
          lastError = errJson.error?.message || `HTTP ${response.status}`;
          if ([404, 429, 500, 503].includes(response.status)) {
            continue;
          }
          throw new Error(lastError);
        }

        const data = await response.json();
        const rawJson = data.candidates?.[0]?.content?.parts?.[0]?.text;
        const parsed = JSON.parse(rawJson);

        if (parsed && parsed.calories > 0) {
          calorieInput.value = parsed.calories;
          if (!mealText && parsed.short_label) {
            entryNoteInput.value = parsed.short_label;
          }
          if (navigator.vibrate) navigator.vibrate(25);
          showToast(`Estimated ~${parsed.calories} kcal (${model})`);
          return;
        }
      } catch (innerErr) {
        clearTimeout(timeoutId);
        lastError = innerErr.name === "AbortError" ? `${model} timed out` : innerErr.message;
        if (lastError.includes("API_KEY") || lastError.includes("403")) {
          throw innerErr;
        }
      }
    }

    throw new Error(lastError);
  } catch (err) {
    console.error("Gemini error:", err);
    showToast(`AI Error: ${err.message.slice(0, 90)}`);
  } finally {
    btn.disabled = false;
    btn.textContent = originalBtnText;
  }
}