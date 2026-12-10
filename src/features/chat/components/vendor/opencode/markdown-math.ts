// OpenCode v2.4.4 ui/src/context/marked-parser.tsx (licenses/OpenCode-MIT.txt).
const mathFenceLanguages = new Set(["latex", "math"])

/** Whether a fence's info string names display math, as ```` ```latex ```` and ```` ```math ```` do in the TUI. */
export function isMathFence(lang: string | undefined) {
  return mathFenceLanguages.has(lang?.match(/^\S*/)?.[0].toLowerCase() ?? "")
}
