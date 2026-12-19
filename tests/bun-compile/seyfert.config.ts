import { config } from 'seyfert';

export default config.http({
	token: process.env.SEYFERT_TEST_TOKEN ?? '',
	applicationId: '123',
	publicKey: 'test',
	locations: { base: 'src', commands: 'actions', langs: 'i18n' },
});
