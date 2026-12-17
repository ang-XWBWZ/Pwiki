// Keep keyword search independent of ONNX, image libraries and model downloads.
export async function loadSemanticRuntime() {
  try {
    return await import("@huggingface/transformers");
  } catch (cause) {
    throw new Error(
      'Cannot load the optional semantic runtime. Install it in the same Node environment: npm install -g "@huggingface/transformers@^3" (omit -g for a local install). Keyword search (-k) works without it.',
      { cause },
    );
  }
}
