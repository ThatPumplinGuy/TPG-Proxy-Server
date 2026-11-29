export function expectedAccountMatches(
  authenticatedUserId: string | null | undefined,
  expectedUserId: string | null | undefined,
): boolean {
  return Boolean(
    authenticatedUserId &&
    expectedUserId &&
    authenticatedUserId === expectedUserId,
  );
}
