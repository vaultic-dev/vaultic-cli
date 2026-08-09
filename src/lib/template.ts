/**
 * Renders arbitrary text/config-file templates against a secrets map, in the spirit of Doppler's
 * `secrets substitute` (see docs/features/secret-injection-templates.md for the full design).
 *
 * Supported directives:
 *   {{.NAME}}                required substitution of a top-level secret
 *   {{/* comment *\/}}         stripped from output
 *   {{with .NAME}}...{{end}}          optional block, skipped if NAME is missing/empty
 *   {{with fromjson .NAME}}...{{end}} parses NAME as JSON, binds it as "." inside the block
 *   {{tojson .NAME}}                  JSON-encodes NAME's raw value (e.g. multiline -> one line)
 */

export class TemplateError extends Error {}

interface FieldExpr {
  kind: "field";
  path: string[];
}

interface FuncExpr {
  kind: "func";
  name: "tojson" | "fromjson";
  arg: FieldExpr;
}

type Expr = FieldExpr | FuncExpr;

interface TextNode {
  type: "text";
  value: string;
}

interface ExprNode {
  type: "expr";
  expr: Expr;
}

interface WithNode {
  type: "with";
  expr: Expr;
  body: Node[];
}

type Node = TextNode | ExprNode | WithNode;

type Token = { kind: "text"; value: string } | { kind: "directive"; raw: string };

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  const re = /\{\{([\s\S]*?)\}\}/g;
  let lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source))) {
    if (m.index > lastIndex) tokens.push({ kind: "text", value: source.slice(lastIndex, m.index) });
    tokens.push({ kind: "directive", raw: m[1] });
    lastIndex = re.lastIndex;
  }
  if (lastIndex < source.length) tokens.push({ kind: "text", value: source.slice(lastIndex) });
  return tokens;
}

function parseFieldExpr(raw: string): FieldExpr {
  if (raw === ".") return { kind: "field", path: [] };
  if (!raw.startsWith(".")) {
    throw new TemplateError(`invalid template expression "${raw}" — expected a field reference like ".NAME"`);
  }
  const path = raw
    .slice(1)
    .split(".")
    .filter((s) => s.length > 0);
  if (path.length === 0) {
    throw new TemplateError(`invalid template expression "${raw}"`);
  }
  return { kind: "field", path };
}

function parseExpr(raw: string): Expr {
  if (raw.startsWith("tojson ")) return { kind: "func", name: "tojson", arg: parseFieldExpr(raw.slice(7).trim()) };
  if (raw.startsWith("fromjson "))
    return { kind: "func", name: "fromjson", arg: parseFieldExpr(raw.slice(9).trim()) };
  return parseFieldExpr(raw);
}

function parse(source: string): Node[] {
  const tokens = tokenize(source);
  let i = 0;

  function parseNodes(insideWith: boolean): Node[] {
    const nodes: Node[] = [];
    while (i < tokens.length) {
      const t = tokens[i];
      if (t.kind === "text") {
        nodes.push({ type: "text", value: t.value });
        i++;
        continue;
      }
      const raw = t.raw.trim();
      if (raw.startsWith("/*")) {
        if (!raw.endsWith("*/")) throw new TemplateError(`unterminated comment: {{${t.raw}}}`);
        i++;
        continue;
      }
      if (raw === "end") {
        if (!insideWith) throw new TemplateError("{{end}} without a matching {{with}}");
        i++;
        return nodes;
      }
      if (raw === "with" || raw.startsWith("with")) {
        if (!raw.startsWith("with ")) {
          throw new TemplateError('{{with}} needs a field expression, e.g. "{{with .NAME}}"');
        }
        i++;
        const expr = parseExpr(raw.slice(5).trim());
        const body = parseNodes(true);
        nodes.push({ type: "with", expr, body });
        continue;
      }
      i++;
      nodes.push({ type: "expr", expr: parseExpr(raw) });
    }
    if (insideWith) throw new TemplateError("unclosed {{with}} block: missing {{end}}");
    return nodes;
  }

  return parseNodes(false);
}

function stringifyValue(v: unknown): string {
  if (v === undefined || v === null) return "";
  if (typeof v === "string") return v;
  return JSON.stringify(v);
}

function resolveField(expr: FieldExpr, contexts: unknown[], required: boolean, missing: Set<string>): unknown {
  const current = contexts[contexts.length - 1];
  if (expr.path.length === 0) return current;
  let val: unknown = current;
  for (const seg of expr.path) {
    if (val !== null && typeof val === "object" && seg in (val as Record<string, unknown>)) {
      val = (val as Record<string, unknown>)[seg];
    } else {
      val = undefined;
      break;
    }
  }
  // Only a direct reference to a top-level secret (contexts.length === 1, i.e. not nested inside
  // a `with` block) is required to exist — fields resolved against an already-bound `with`
  // context (a JSON object, or the with-value itself) resolve missing/absent fields to "" instead
  // of failing, since Vaultic can't tell "field omitted on purpose" from "typo" once inside JSON.
  if (required && val === undefined && contexts.length === 1) {
    missing.add(expr.path.join("."));
  }
  return val;
}

function evalExpr(expr: Expr, contexts: unknown[], required: boolean, missing: Set<string>): unknown {
  if (expr.kind === "field") return resolveField(expr, contexts, required, missing);

  if (expr.name === "tojson") {
    const val = resolveField(expr.arg, contexts, required, missing);
    return JSON.stringify(val ?? "");
  }

  // fromjson: only ever used to produce a `with` pipeline value, so a missing/empty secret is
  // never a hard failure here — it's the `with` block's job to skip on an undefined result.
  const name = expr.arg.path.join(".") || ".";
  const val = resolveField(expr.arg, contexts, false, missing);
  if (val === undefined || val === "") return undefined;
  if (typeof val !== "string") {
    throw new TemplateError(`fromjson: "${name}" is not a plain secret value`);
  }
  try {
    return JSON.parse(val);
  } catch (err) {
    throw new TemplateError(`fromjson: secret "${name}" is not valid JSON (${err instanceof Error ? err.message : String(err)})`);
  }
}

function renderNodes(nodes: Node[], contexts: unknown[], missing: Set<string>): string {
  let out = "";
  for (const node of nodes) {
    if (node.type === "text") {
      out += node.value;
    } else if (node.type === "expr") {
      out += stringifyValue(evalExpr(node.expr, contexts, true, missing));
    } else {
      const val = evalExpr(node.expr, contexts, false, missing);
      if (val === undefined || val === "") continue;
      out += renderNodes(node.body, [...contexts, val], missing);
    }
  }
  return out;
}

/**
 * Renders `source` against `secrets` (a flat key -> value map, as returned by the environment
 * export endpoint). Throws `TemplateError` if the template is malformed, or if it directly
 * references a secret that doesn't exist in this environment (wrap the reference in
 * `{{with .NAME}}...{{end}}` to make it optional instead).
 */
export function renderTemplate(source: string, secrets: Record<string, string>): string {
  const nodes = parse(source);
  const missing = new Set<string>();
  const out = renderNodes(nodes, [secrets], missing);
  if (missing.size > 0) {
    throw new TemplateError(
      `Template references secret(s) not found in this environment: ${[...missing].sort().join(", ")}`
    );
  }
  return out;
}
