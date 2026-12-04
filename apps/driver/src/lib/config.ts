/**
 * A release build must talk to the client's own server over https; a build still carrying the placeholder host, or a
 * plain http address, would send the driver's position and session in the clear or nowhere.
 */
export function apiUrlProblem(url: string, dev: boolean): boolean {
  if (dev) return false;
  return !/^https:\/\/[^/]+/.test(url) || url.includes('REPLACE-WITH');
}
