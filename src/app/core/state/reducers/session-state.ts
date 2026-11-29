/**
 * Session-wide state: everything about a session that is not a timeline entity
 * or a plan.
 */
import type {
  ActivityState,
  BackgroundItem,
  ConfigOption,
  SessionEvent,
  SessionInfo,
  Usage,
} from '../../acp/model/types';

export interface SessionState {
  config: ConfigOption[];
  commands: import('../../acp/model/types').AvailableCommand[];
  activity: ActivityState;
  stopReason: string | null;
  background: BackgroundItem[];
  info: SessionInfo;
  usage: Usage;
}

export function initialSessionState(): SessionState {
  return {
    config: [],
    commands: [],
    activity: 'idle',
    stopReason: null,
    background: [],
    info: {},
    usage: { used: 0, size: 0, cost: null },
  };
}

export function reduceSessionState(state: SessionState, event: SessionEvent): SessionState {
  switch (event.t) {
    case 'config':
      return { ...state, config: event.options };
    case 'commands':
      return { ...state, commands: event.commands };
    case 'activity':
      return {
        ...state,
        activity: event.state,
        stopReason: event.stopReason ?? null,
        background: event.background ?? state.background,
      };
    case 'info': {
      const info = { ...state.info };
      if (event.title !== undefined) info.title = event.title;
      if (event.updatedAt !== undefined) info.updatedAt = event.updatedAt;
      return { ...state, info };
    }
    case 'usage': {
      const usage: Usage = { used: event.used, size: event.size };
      if (event.cost !== undefined) usage.cost = event.cost;
      else usage.cost = state.usage.cost;
      if (event.at !== undefined) usage.at = event.at;
      else usage.at = state.usage.at;
      return { ...state, usage };
    }
    default:
      return state;
  }
}
