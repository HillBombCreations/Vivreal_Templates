/**
 * Reads every component's source as a tree, so an accessibility guard covers the states no render
 * reaches (a closed notice, a phone's box). The site engine's guard reads its own source the same way
 * (vivreal-site-renderer `src/__fixtures__/jsxSweep.ts`).
 */
import ts from 'typescript';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const repo = process.cwd();

/** One JSX tag: its name, its attributes as written, and where it is. */
export interface JsxTag {
  tag: string;
  /** Attribute name to its source text (`"x"`, `{x}`, or `true` alone). */
  attrs: Record<string, string>;
  /** What is spread into the tag, as written. */
  spreads: string[];
  line: number;
}

export function jsxTags(source: string): JsxTag[] {
  const file = ts.createSourceFile('x.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out: JsxTag[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const attrs: Record<string, string> = {};
      const spreads: string[] = [];
      for (const a of node.attributes.properties) {
        if (ts.isJsxSpreadAttribute(a)) spreads.push(a.expression.getText());
        else attrs[a.name.getText()] = a.initializer ? a.initializer.getText() : 'true';
      }
      out.push({ tag: node.tagName.getText(), attrs, spreads, line: file.getLineAndCharacterOfPosition(node.getStart()).line + 1 });
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return out;
}

/** Every component file under src, tests apart. */
export function componentFiles(dir = join(repo, 'src')): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return componentFiles(p);
    return e.name.endsWith('.tsx') && !e.name.includes('.test.') ? [relative(repo, p).split(sep).join('/')] : [];
  });
}

/** Every tag in every component, with its file. */
export function everyTag(): Array<JsxTag & { file: string }> {
  return componentFiles().flatMap((file) => jsxTags(readFileSync(join(repo, file), 'utf8')).map((t) => ({ ...t, file })));
}
