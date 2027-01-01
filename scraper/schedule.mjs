// The Windows commands behind `tekjobs schedule`, apart from the CLI so they can be read and tested anywhere.

export const TASK_NAME = 'TekJobs Daily Scan';

/**
 * Two commands: make the daily task, then let it catch up. Left alone, Task Scheduler drops a morning the computer
 * sleeps through, and schtasks has no switch for that, so the second command is PowerShell. Neither uses a `$`,
 * so both can be pasted into PowerShell as well as a command prompt.
 */
export function windowsSchedule({ time, script, name = TASK_NAME }) {
  return {
    create: `schtasks /Create /F /SC DAILY /ST ${time} /TN "${name}" /TR "\\"${script}\\""`,
    catchUp: `powershell -NoProfile -Command "Set-ScheduledTask -TaskName '${name}' -Settings (New-ScheduledTaskSettingsSet -StartWhenAvailable)"`,
  };
}
