import { apiUrlProblem } from './config';

describe('install address', () => {
  it('lets a development build use any address', () => {
    expect(apiUrlProblem('http://10.0.2.2:3000/api/v1', true)).toBe(false);
  });

  it('refuses a release build with plain http or the placeholder host', () => {
    expect(apiUrlProblem('https://lms.client.in/api/v1', false)).toBe(false);
    expect(apiUrlProblem('http://lms.client.in/api/v1', false)).toBe(true);
    expect(apiUrlProblem('https://REPLACE-WITH-CLIENT-HOST/api/v1', false)).toBe(true);
    expect(apiUrlProblem('https://', false)).toBe(true);
  });
});
