export function rememberNavigationResult<T>(cache: Record<string, T>, key: string, value: T) {
  delete cache[key];
  cache[key] = value;
  const keys = Object.keys(cache);
  if (keys.length > 32) delete cache[keys[0]!];
}
