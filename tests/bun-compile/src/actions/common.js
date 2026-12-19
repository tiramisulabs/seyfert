const { Command, Declare } = require('seyfert');

// CommonJS output from TypeScript's export default.
Object.defineProperty(exports, '__esModule', { value: true });
exports.default = Declare({ name: 'common', description: 'CommonJS' })(class Common extends Command {});
