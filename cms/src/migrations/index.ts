import * as migration_20261204_084607_initial from './20261204_084607_initial';

export const migrations = [
  {
    up: migration_20261204_084607_initial.up,
    down: migration_20261204_084607_initial.down,
    name: '20261204_084607_initial'
  },
];
