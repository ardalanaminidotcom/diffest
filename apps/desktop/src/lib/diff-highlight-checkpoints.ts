/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
import {
  type DiffsHighlighter,
  type RenderDiffOptions,
  cleanLastNewline,
} from "@pierre/diffs";
import { getTokenOptions } from "@pierre/diffs/worker/extension";

type Tokens = ReturnType<DiffsHighlighter["codeToTokens"]> & { grammarState?: GrammarState; };

// These are the TextMate fields that survive between lines in the pinned Shiki version.
interface Scope {
  scopeName: string;
  parent: Scope | null;
}

interface AttributedScope {
  tokenAttributes: number;
  scopePath: Scope;
  parent: AttributedScope | null;
}

interface TextMateStack {
  ruleId: number;
  endRule: string | null;
  beginRuleCapturedEOL: boolean;
  nameScopesList: AttributedScope | null;
  contentNameScopesList: AttributedScope | null;
  parent: TextMateStack | null;
}

interface GrammarState {
  constructor: new (stacks: Record<string, TextMateStack | undefined>, language: string) => GrammarState;
  themes: string[];
  getInternalStack(theme: string): TextMateStack | undefined;
}

interface Grammar {
  name: string;
  tokenizeLine2(line: string, stack: TextMateStack | undefined): { ruleStack: TextMateStack; };
}

interface Primitive {
  getLanguage(language: string): Grammar;
  setTheme(theme: string): unknown;
}

const checkpointLines = 128;

function sameScopes(first: AttributedScope | null, second: AttributedScope | null): boolean {
  while (first !== second) {
    if (!first || !second || first.tokenAttributes !== second.tokenAttributes) return false;
    let left: Scope | null = first.scopePath;
    let right: Scope | null = second.scopePath;
    while (left !== right) {
      if (!left || !right || left.scopeName !== right.scopeName) return false;
      left = left.parent;
      right = right.parent;
    }
    first = first.parent;
    second = second.parent;
  }
  return true;
}

function sameStack(first: TextMateStack | null, second: TextMateStack | null): boolean {
  while (first !== second) {
    if (!first || !second || first.ruleId !== second.ruleId || first.endRule !== second.endRule
      || first.beginRuleCapturedEOL !== second.beginRuleCapturedEOL
      || !sameScopes(first.nameScopesList, second.nameScopesList)
      || !sameScopes(first.contentNameScopesList, second.contentNameScopesList)) return false;
    first = first.parent;
    second = second.parent;
  }
  return true;
}

class FileCheckpoints {

  public readonly states: Array<GrammarState | undefined>;

  readonly #highlighter: DiffsHighlighter;

  readonly #tokenOptions: ReturnType<typeof getTokenOptions>;

  readonly #primitive: Primitive | undefined;

  readonly #grammar: Grammar | undefined;

  public readonly lines: string[];

  public constructor(
    { lines, language }: {
      lines: string[];
      language: Parameters<typeof getTokenOptions>[0];
    },
    highlighter: DiffsHighlighter,
    options: RenderDiffOptions,
  ) {
    this.lines = lines;
    this.#highlighter = highlighter;
    this.#tokenOptions = getTokenOptions(language, options.theme, options.tokenizeMaxLineLength);
    const backend = highlighter as DiffsHighlighter & { raw?: { getInternalContext(): Primitive; }; };
    const primitive = backend.raw?.getInternalContext();
    const initial = primitive && highlighter.hasLoadedLanguages([language]) ? this.tokens("").grammarState : void 0;
    this.states = [initial];
    if (initial && primitive) {
      this.#primitive = primitive;
      this.#grammar = primitive.getLanguage(language);
    }
  }

  public get lastBlock(): number {
    return Math.ceil(this.lines.length / checkpointLines);
  }

  public endOf(block: number): number {
    return Math.min((block + 1) * checkpointLines, this.lines.length);
  }

  public tokens(text: string, state?: GrammarState): Tokens {
    const options = {
      ...this.#tokenOptions,
      grammarState: state,
    };
    return this.#highlighter.codeToTokens(text, options);
  }

  public text(block: number): string {
    return cleanLastNewline(this.lines.slice(block * checkpointLines, this.endOf(block)).join(""));
  }

  public advance(block: number): void {
    const state = this.states[block];
    const grammar = this.#grammar;
    const primitive = this.#primitive;
    if (!state || !grammar || !primitive) {
      this.states[block + 1] = this.tokens(this.text(block), state).grammarState;
      return;
    }

    // Match Shiki's state advancement, including its handling of blank and oversized lines.
    const stacks: Record<string, TextMateStack | undefined> = {};
    const limit = this.#tokenOptions.tokenizeMaxLineLength ?? 0;
    const end = this.endOf(block);
    for (const theme of state.themes) {
      primitive.setTheme(theme);
      let stack = state.getInternalStack(theme);
      for (let index = block * checkpointLines; index < end; index++) {
        const raw = this.lines[index] ?? "";
        const line = raw.endsWith("\r") ? raw.slice(0, -1) : cleanLastNewline(raw);
        if (line && (limit <= 0 || line.length < limit)) stack = grammar.tokenizeLine2(line, stack).ruleStack;
      }
      stacks[theme] = stack;
    }
    const { constructor: State } = state;
    this.states[block + 1] = new State(stacks, grammar.name);
  }

  public canShare(second: FileCheckpoints, block: number): boolean {
    if (!this.#grammar || this.#grammar !== second.#grammar || this.endOf(block) !== second.endOf(block)) return false;
    const left = this.states[block];
    const right = second.states[block];
    if (!left || !right) return false;
    if (left !== right && !left.themes.every(theme => sameStack(
      left.getInternalStack(theme) ?? null,
      right.getInternalStack(theme) ?? null,
    ))) return false;
    const end = this.endOf(block);
    for (let index = block * checkpointLines; index < end; index++) {
      const line = this.lines[index];
      if (line !== second.lines[index]) return false;
    }
    return true;
  }

}

export { FileCheckpoints, checkpointLines };
export type { Tokens };
