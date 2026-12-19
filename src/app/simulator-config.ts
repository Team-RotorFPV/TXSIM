/**
 * Unified simulator link modes, radio profiles, and backend state shared
 * between the browser UI and the local Node server.
 */

export type LinkMode = 'udp' | 'local-sitl' | 'wsl-gazebo' | 'elrs';
export type RadioProfile = 'auto' | 'txsim' | 'addc' | 'elrs';
export type ResolvedProfile = 'txsim' | 'addc' | 'elrs';
export type ElrsLinkProtocol = 'auto' | 'mavlink' | 'crsf';

export interface SimulatorSettings {
  mode: LinkMode;
  profile: RadioProfile;
  udp: {
    sitlPort: number;
    telemetry: string;
  };
  localSitl: {
    sitlPort: number;
    telemetryPort: number;
  };
  wslGazebo: {
    distro: string;
    sitlPort: number;
    telemetryPort: number;
  };
  elrs: {
    distro: string;
    link: ElrsLinkProtocol;
    receiverPort: number;
    telemetryPort: number;
    modulePort: number;
    usbPort: number;
    worldPort: number;
  };
}

export interface BackendState {
  phase: 'ready' | 'starting' | 'error';
  message: string | null;
  detail: string | null;
  processRunning: boolean;
  elrsLink: 'mavlink' | 'crsf' | null;
  usbPort: number | null;
  wslAddress: string | null;
}

export interface SimulatorState {
  settings: SimulatorSettings;
  backend: BackendState;
  configurable: boolean;
}

export const SIMULATOR_STATE_PATH = '/__txsim/state';
export const SIMULATOR_CONFIG_PATH = '/__txsim/config';
export const SIMULATOR_RETRY_PATH = '/__txsim/retry';
export const SIMULATOR_STOP_PATH = '/__txsim/stop-backend';

export const DEFAULT_SIMULATOR_SETTINGS: SimulatorSettings = {
  mode: 'udp',
  profile: 'auto',
  udp: {
    sitlPort: 5501,
    telemetry: 'udp:14551',
  },
  localSitl: {
    sitlPort: 5561,
    telemetryPort: 15461,
  },
  wslGazebo: {
    distro: 'Ubuntu',
    sitlPort: 5651,
    telemetryPort: 5775,
  },
  elrs: {
    distro: 'Ubuntu',
    link: 'auto',
    receiverPort: 5776,
    telemetryPort: 5775,
    modulePort: 5790,
    usbPort: 5791,
    worldPort: 5792,
  },
};

export function cloneSettings(settings: SimulatorSettings = DEFAULT_SIMULATOR_SETTINGS): SimulatorSettings {
  return {
    mode: settings.mode,
    profile: settings.profile,
    udp: { ...settings.udp },
    localSitl: { ...settings.localSitl },
    wslGazebo: { ...settings.wslGazebo },
    elrs: { ...settings.elrs },
  };
}

export function resolveRadioProfile(profile: RadioProfile, mode: LinkMode): ResolvedProfile {
  if (profile !== 'auto') return profile;
  switch (mode) {
    case 'wsl-gazebo':
      return 'addc';
    case 'elrs':
      return 'elrs';
    case 'udp':
    case 'local-sitl':
      return 'txsim';
  }
}
