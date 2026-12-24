/** The CPU time this process has used, in ms: unlike time on a clock, a busy machine does not stretch it. */
export const cpuMs = (): number => {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1000;
};
/** A slow pattern stopped at a limit of 500 ms or less uses well under this; left alone it uses minutes. */
export const STOPPED_CPU_MS = 10_000;
