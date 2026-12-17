declare module 'diff-match-patch' {
  type Diff = [number, string];
  interface Patch {
    start1: number;
    start2: number;
    length1: number;
    length2: number;
    diffs: Diff[];
  }
  export default class DiffMatchPatch {
    Diff_Timeout: number;
    diff_main(a: string, b: string, lines?: boolean): Diff[];
    diff_linesToChars_(
      a: string,
      b: string
    ): { chars1: string; chars2: string; lineArray: string[] };
    diff_charsToLines_(diffs: Diff[], lines: string[]): void;
    diff_xIndex(diffs: Diff[], index: number): number;
    patch_make(a: string, b: string): Patch[];
    patch_apply(patches: Patch[], text: string): [string, boolean[]];
  }
}
