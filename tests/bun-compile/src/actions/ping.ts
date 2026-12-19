import { Command, Declare } from 'seyfert';

@Declare({ name: 'ping', description: 'Ping' })
export default class Ping extends Command {}
