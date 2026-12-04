import * as migration_20261204_084607_initial from './20261204_084607_initial';
import * as migration_20261204_103554_orders from './20261204_103554_orders';
import * as migration_20261204_103849_order_refunds from './20261204_103849_order_refunds';

export const migrations = [
  {
    up: migration_20261204_084607_initial.up,
    down: migration_20261204_084607_initial.down,
    name: '20261204_084607_initial',
  },
  {
    up: migration_20261204_103554_orders.up,
    down: migration_20261204_103554_orders.down,
    name: '20261204_103554_orders',
  },
  {
    up: migration_20261204_103849_order_refunds.up,
    down: migration_20261204_103849_order_refunds.down,
    name: '20261204_103849_order_refunds'
  },
];
