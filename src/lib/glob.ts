function globToRegExp(glob: string): RegExp {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`);
}

export function filterKeys(keys: string[], include: string[], exclude: string[]): string[] {
  const includeRe = include.length > 0 ? include.map(globToRegExp) : [/.*/];
  const excludeRe = exclude.map(globToRegExp);
  return keys.filter((k) => includeRe.some((re) => re.test(k)) && !excludeRe.some((re) => re.test(k)));
}
