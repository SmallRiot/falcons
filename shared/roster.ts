type PlayerName = { first_name: string; last_name: string | null };
export const rosterName = (u: PlayerName) => [u.last_name, u.first_name].filter(Boolean).join(' ');
export const compareRoster = (a: PlayerName, b: PlayerName) => rosterName(a).localeCompare(rosterName(b), 'ru');
