// The signed request left the browser, but no verified admission came back.
// Do not let the user re-sign this draft or present the attempt as accepted.
export class UnconfirmedSubmissionError extends Error {
  constructor(readonly hash: string, cause: unknown) {
    super('Submission could not be confirmed. Check this hash in Wallet before trying again.', { cause });
  }
}
