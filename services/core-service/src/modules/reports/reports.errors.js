export class ReportLimitExceeded extends RangeError {
  constructor() {
    super('Report booking budget exceeded');
  }
}
export class ReportDeadlineExceeded extends Error {
  constructor() {
    super('Report deadline exceeded');
  }
}

export class ReportResourceNotFound extends Error {}
