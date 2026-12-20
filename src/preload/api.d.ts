import type { RoverApi } from '../shared/types';

declare global {
  interface Window {
    rover: RoverApi;
  }
}

export {};
