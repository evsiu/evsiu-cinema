// Opt-in switches read from the environment at the moment they are used (so a test can flip one, and a restart is the only deploy step).
// Default OFF; docs/notes/backlog-zk-2026-11-06.md says what it does and the decision it needs.
//   SEERR_WITHDRAW_ON_CANCEL   cancelling a season also withdraws this profile's open Seerr request when it is for exactly that season
// (PRIORITISE_FIRST_EPISODE is gone, 8 Dec 2026: a show request is now always one episode, so there is no rest to queue ahead of.)
export type FlagName = 'SEERR_WITHDRAW_ON_CANCEL';

/** default ON; set to off / 0 / false / no to turn it off */
export function flagOffSwitch(name: 'UPNEXT_REMOVE_DELETES_WARM' | 'ROW_REMOVE_OFFLOAD', env: NodeJS.ProcessEnv = process.env): boolean {
  return /^(off|0|false|no)$/i.test((env[name] ?? '').trim());
}

export function flagOn(name: FlagName, env: NodeJS.ProcessEnv = process.env): boolean {
  return /^(on|1|true|yes)$/i.test((env[name] ?? '').trim());
}
