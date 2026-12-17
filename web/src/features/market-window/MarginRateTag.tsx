interface Props {
  readonly rate: number | undefined;
  readonly testId: string;
}

export function MarginRateTag({ rate, testId }: Props) {
  if (rate === undefined) return null;
  return <span className="win-tag mw-head-margin" title={`종목 증거금률 ${rate}%`} data-testid={testId}>증 {rate}%</span>;
}
