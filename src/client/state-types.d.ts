import type {LinkView} from '../../kitten/web/reconnect.ts';

export interface ListSummary {
  key: string;
  name: string;
  count: number;
  owner: number;
  clientId: string;
}

export interface RoundTimer { end: number; max: number }

export interface SharedState {
  started: boolean;
  gameOver: boolean;
  players: number;
  numCorrect: number;
  numIncorrect: number;
  allCategories: string[];
  enabledCategories: string[];
  categoryCounts: Record<string, number>;
  selectedWordCount: number;
  customLists: ListSummary[];
  timer: RoundTimer | null;
}

export interface PersonalStats {
  correctClicks: number;
  incorrectClicks: number;
  othersClicked: number;
}

export interface PhraseDisplay {
  Phrase: string;
  type?: string;
}

export interface AppState {
  gameid: string | null;
  playerid: string | null;
  playerCount: number;
  activePhrase: PhraseDisplay | null;
  buttons: PhraseDisplay[];
  started: boolean;
  gameOver: boolean;
  startDate: Date | null;
  numCorrect: number;
  numIncorrect: number;
  timerStartDate: Date;
  maxTime: number;
  timeLeft?: number;
  gameReplaced: boolean;
  waiting: boolean;
  gameFullError: number;
  gameNotFound: boolean;
  joins: number;
  unreachable: boolean;
  connected: boolean;
  everConnected: boolean;
  link: LinkView | null;
  serverMaxTime: number | null;
  timerFrozenAt: Date | null;
  joinCode: string;
  personalStats: PersonalStats | null;
  serverError: string | null;
  allCategories: string[];
  enabledCategories: string[];
  categoryCounts: Record<string, number>;
  selectedWordCount: number;
  customLists: (ListSummary & {mine: boolean})[];
}
