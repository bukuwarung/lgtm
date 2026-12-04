// A pattern, whether it sets or unsets the attribute, and which: linguist-generated, linguist-binary, or filter=lfs
// (the file is stored in Git LFS).
export type Rule = [RegExp, boolean, 'generated' | 'binary' | 'lfs'];

// gitattributes glob → RegExp. No "/" matches the basename at any depth; with "/" it is anchored to the root.
function globToRe(pattern: string): RegExp {
  const p = pattern.replace(/^\//, '');
  let re = '';
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === '*' && p[i + 1] === '*') {
      if (p[i + 2] === '/') (re += '(?:.*/)?'), (i += 2);
      else (re += '.*'), i++;
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|\\]/g, '\\$&'); // [...] classes pass through as-is
  }
  return new RegExp(pattern.includes('/') ? `^${re}$` : `(?:^|/)${re}$`);
}

export function parseGeneratedRules(text: string): Rule[] {
  const rules: Rule[] = [];
  for (const line of text.split('\n')) {
    const [pattern, ...attrs] = line.trim().split(/\s+/);
    if (!pattern || pattern.startsWith('#')) continue;
    for (const a of attrs) {
      const m = a.match(/^([-!]?)linguist-(generated|binary)(?:=(true|false))?$/);
      const f = a.match(/^([-!]?)filter(?:=(\S+))?$/); // filter=lfs sets it; another filter, -filter or !filter unsets it
      if (!m && !f) continue;
      const rule: [boolean, Rule[2]] = m ? [!m[1] && m[3] !== 'false', m[2] as 'generated' | 'binary'] : [!f![1] && f![2] === 'lfs', 'lfs'];
      try {
        rules.push([globToRe(pattern), ...rule]);
      } catch {
        // malformed pattern: git ignores it too
      }
    }
  }
  return rules;
}

// What GitHub hides as generated with no .gitattributes saying so (Linguist's generated.rb, by name): lockfiles and
// build-tool wrappers. yarn.lock, go.sum, Gemfile.lock and Podfile.lock aren't on it, so they show, as on GitHub.
const LINGUIST = /(^|\/)(npm-shrinkwrap\.json|package-lock\.json|pnpm-lock\.yaml|bun\.lockb?|composer\.lock|Cargo\.lock|Gopkg\.lock|glide\.lock|poetry\.lock|pdm\.lock|uv\.lock|pixi\.lock|Pipfile\.lock|deno\.lock|flake\.lock|MODULE\.bazel\.lock|apm\.lock\.yaml|mise(\.[^/]+)?\.lock|\.terraform\.lock\.hcl|Package\.resolved|gradlew(\.bat)?|mvnw(\.cmd)?)$/;

// Marked generated or binary; per attribute, the last matching rule wins, as in git (-linguist-generated shows one of
// Linguist's again).
const marked = (rules: Rule[], path: string, attr: Rule[2], initial = false) => rules.reduce((acc, [re, on, a]) => (a === attr && re.test(path) ? on : acc), initial);
export const isGenerated = (rules: Rule[], path: string) => marked(rules, path, 'generated', LINGUIST.test(path)) || marked(rules, path, 'binary');
export const inLfs = (rules: Rule[], path: string) => marked(rules, path, 'lfs');
