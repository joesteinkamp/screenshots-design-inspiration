# shellcheck shell=bash
#
# Resolves which GGUF pair the tagger should use. Sourced by
# download-tagger-model.sh and start-local-tagger.sh so both always agree —
# downloading one size and serving another is an easy mistake to make.
#
#   TAGGER_MODEL_SIZE=4b   (default) Qwen3.5-4B, ~3.4 GB. What CI uses.
#   TAGGER_MODEL_SIZE=3b             Qwen2.5-VL-3B, ~3.3 GB. Previous default.
#   TAGGER_MODEL_SIZE=7b             Qwen2.5-VL-7B, ~6.0 GB. Previous
#                                    higher-quality option.
#
# An explicit TAGGER_MODEL_REPO / TAGGER_MODEL_FILE / TAGGER_MMPROJ_FILE still
# wins, so pinning a quant we don't enumerate here doesn't need a code change.

TAGGER_MODEL_SIZE="$(printf '%s' "${TAGGER_MODEL_SIZE:-4b}" | tr '[:upper:]' '[:lower:]')"

case "$TAGGER_MODEL_SIZE" in
  4b) _tagger_model="Qwen3.5-4B";             _tagger_mmproj_quant="Q8_0" ;;
  3b) _tagger_model="Qwen2.5-VL-3B-Instruct"; _tagger_mmproj_quant="f16" ;;
  7b) _tagger_model="Qwen2.5-VL-7B-Instruct"; _tagger_mmproj_quant="f16" ;;
  *)
    echo "Unknown TAGGER_MODEL_SIZE '${TAGGER_MODEL_SIZE}' (expected '4b', '3b' or '7b')." >&2
    exit 1
    ;;
esac

TAGGER_MODEL_REPO="${TAGGER_MODEL_REPO:-ggml-org/${_tagger_model}-GGUF}"
TAGGER_MODEL_FILE="${TAGGER_MODEL_FILE:-${_tagger_model}-Q4_K_M.gguf}"
TAGGER_MMPROJ_FILE="${TAGGER_MMPROJ_FILE:-mmproj-${_tagger_model}-${_tagger_mmproj_quant}.gguf}"

unset _tagger_model _tagger_mmproj_quant
