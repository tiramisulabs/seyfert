import { describe, expect, test } from 'vitest';
import {
	type APIContainerComponent,
	type APISectionComponent,
	ComponentType,
	componentFactory,
	File,
	MediaGalleryItem,
	MenuActionItem,
	MenuActionItemStyle,
	OverflowMenu,
	OverflowMenuGroup,
	PollBuilder,
	RadioGroup,
	RadioGroupOption,
	Thumbnail,
	ThumbnailSize,
	UnfurledMediaItemContentScanFlags,
	UnfurledMediaItemFlags,
} from '../lib';
import { SeyfertError } from '../lib/common';

function expectSeyfertCode(run: () => unknown, code: string, component: string) {
	let thrown: unknown;

	try {
		run();
	} catch (error) {
		thrown = error;
	}

	expect(thrown).toBeInstanceOf(SeyfertError);
	expect(thrown).toMatchObject({
		code,
		metadata: expect.objectContaining({ component }),
	});
}

describe('builder toJSON validation', () => {
	test('media builders strip received metadata at serialization without changing the received component', () => {
		const media = {
			url: 'https://example.com/image.png',
			proxy_url: 'https://example.com/proxy.png',
			height: 100,
			width: 200,
			content_type: 'image/png',
			placeholder: 'thumbhash',
			placeholder_version: 1,
			flags: UnfurledMediaItemFlags.IsAnimated,
			content_scan_metadata: { flags: UnfurledMediaItemContentScanFlags.IsExplicitContent },
			attachment_id: '123',
		};
		const fileMedia = { ...media, url: 'attachment://image.png' };
		const data: APIContainerComponent = {
			type: ComponentType.Container,
			components: [
				{
					type: ComponentType.Section,
					components: [{ type: ComponentType.TextDisplay, content: 'Image' }],
					accessory: { type: ComponentType.Thumbnail, media, description: 'Preview', spoiler: true },
				},
				{
					type: ComponentType.MediaGallery,
					items: [{ media, description: 'Gallery image', spoiler: true }],
				},
				{ type: ComponentType.File, file: fileMedia, spoiler: true },
			],
		};
		const received = componentFactory(data);
		const original = structuredClone(data);
		const builder = received.toBuilder();

		expect(builder.toJSON()).toEqual({
			type: ComponentType.Container,
			components: [
				{
					type: ComponentType.Section,
					components: [{ type: ComponentType.TextDisplay, content: 'Image' }],
					accessory: {
						type: ComponentType.Thumbnail,
						media: { url: media.url },
						description: 'Preview',
						spoiler: true,
					},
				},
				{
					type: ComponentType.MediaGallery,
					items: [{ media: { url: media.url }, description: 'Gallery image', spoiler: true }],
				},
				{ type: ComponentType.File, file: { url: fileMedia.url }, spoiler: true },
			],
		});
		expect(received.toJSON()).toEqual(original);

		// Metadata can also arrive through structurally compatible variables after construction.
		const thumbnail = new Thumbnail().setMedia(media.url);
		const file = new File().setMedia(fileMedia.url);
		const galleryItem = new MediaGalleryItem().setMedia(media.url);
		thumbnail.data.media = media;
		file.data.file = fileMedia;
		galleryItem.data.media = media;

		expect(thumbnail.toJSON().media).toEqual({ url: media.url });
		expect(file.toJSON().file).toEqual({ url: fileMedia.url });
		expect(galleryItem.toJSON().media).toEqual({ url: media.url });
	});

	test('collapsibles and overflow menus materialize nested children and rebuild outbound JSON', () => {
		const menuSectionData: APISectionComponent = {
			type: ComponentType.Section,
			components: [{ type: ComponentType.TextDisplay, content: 'User' }],
			accessory: {
				type: ComponentType.OverflowMenu,
				groups: [
					{
						label: 'Actions',
						components: [{ type: ComponentType.MenuActionItem, custom_id: 'kick', label: 'Kick' }],
					},
					{
						components: [
							{
								type: ComponentType.MenuActionItem,
								style: MenuActionItemStyle.Link,
								url: 'https://example.com/history',
								label: 'History',
							},
						],
					},
				],
			},
		};
		const data: APIContainerComponent = {
			type: ComponentType.Container,
			components: [
				{
					type: ComponentType.Collapsible,
					items: [
						{
							label: 'Moderation',
							expanded: true,
							components: [
								menuSectionData,
								{
									type: ComponentType.Section,
									components: [{ type: ComponentType.TextDisplay, content: 'Avatar' }],
									accessory: {
										type: ComponentType.Thumbnail,
										media: { url: 'https://example.com/a.png', proxy_url: 'https://example.com/p.png', width: 64 },
										size: ThumbnailSize.Small,
									},
								},
							],
						},
					],
				},
			],
		};

		const received = componentFactory(data) as any;
		const [moderation] = received.components[0].items;
		const [menuSection, avatarSection] = moderation.components;
		expect(moderation.expanded).toBe(true);
		expect(menuSection.accessory.type).toBe(ComponentType.OverflowMenu);
		expect(
			menuSection.accessory.groups.map((group: any) => group.components.map((item: any) => item.customId ?? item.url)),
		).toEqual([['kick'], ['https://example.com/history']]);
		expect(avatarSection.accessory.size).toBe(ThumbnailSize.Small);

		const rebuilt = received.toBuilder().toJSON();
		expect(rebuilt.components[0].items[0].components[0]).toEqual(menuSectionData);
		expect(rebuilt.components[0].items[0].components[1].accessory).toEqual({
			type: ComponentType.Thumbnail,
			media: { url: 'https://example.com/a.png' },
			size: ThumbnailSize.Small,
		});
	});

	test('OverflowMenu requires items in every group and limits them across all groups', () => {
		const items = (count: number) =>
			Array.from({ length: count }, (_, i) => new MenuActionItem().setCustomId(`item-${i}`).setLabel(`Item ${i}`));

		const full = new OverflowMenu().addGroups(
			new OverflowMenuGroup().addComponents(items(5)),
			new OverflowMenuGroup().addComponents(items(3)),
		);
		expect(full.toJSON().groups.flatMap(group => group.components)).toHaveLength(8);

		full.groups[1].addComponents(items(1));
		expectSeyfertCode(() => full.toJSON(), 'INVALID_OPTIONS_LENGTH', 'OverflowMenu');
		expectSeyfertCode(() => new OverflowMenu().toJSON(), 'INVALID_OPTIONS_LENGTH', 'OverflowMenu');
		const withEmptyGroup = new OverflowMenu().addGroups(
			new OverflowMenuGroup().addComponents(items(1)),
			new OverflowMenuGroup().setLabel('Empty'),
		);
		expectSeyfertCode(() => withEmptyGroup.toJSON(), 'INVALID_OPTIONS_LENGTH', 'OverflowMenu');
	});

	test('OverflowMenu.addItems fills a trailing unlabeled group and never joins a labeled one', () => {
		const edit = new MenuActionItem().setCustomId('edit').setLabel('Edit');
		const docs = new MenuActionItem().setURL('https://example.com/docs').setLabel('Docs');
		const ban = new MenuActionItem().setCustomId('ban').setLabel('Ban');

		const menu = new OverflowMenu()
			.addItems(edit)
			.addItems(docs)
			.addGroups(new OverflowMenuGroup().setLabel('Danger').addComponents(ban))
			.addItems(edit);

		expect(menu.toJSON().groups).toEqual([
			{ components: [edit.toJSON(), docs.toJSON()] },
			{ label: 'Danger', components: [ban.toJSON()] },
			{ components: [edit.toJSON()] },
		]);
		// Link items must carry the Link style, or Discord requires a custom_id instead of the URL.
		expect(docs.toJSON()).toMatchObject({ style: MenuActionItemStyle.Link, url: 'https://example.com/docs' });
	});

	test('PollBuilder rejects missing or empty answers', () => {
		const missingAnswers = new PollBuilder().setQuestion({ text: 'Continue?' });
		const emptyAnswers = new PollBuilder().setQuestion({ text: 'Continue?' }).setAnswers([]);

		expectSeyfertCode(() => missingAnswers.toJSON(), 'MISSING_POLL_ANSWERS', 'PollBuilder');
		expectSeyfertCode(() => emptyAnswers.toJSON(), 'MISSING_POLL_ANSWERS', 'PollBuilder');
	});

	test('PollBuilder does not mutate the data it was created from and keeps its layout type', () => {
		const input = { question: { text: 'Old question' }, duration: 24 };
		const snapshot = structuredClone(input);

		const poll = new PollBuilder(input)
			.setQuestion({ text: 'New question' })
			.setDuration(48)
			.allowMultiselect()
			.addAnswers({ text: 'Yes' });

		expect(input).toEqual(snapshot);
		expect(poll.toJSON()).toMatchObject({ question: { text: 'New question' }, duration: 48, allow_multiselect: true });

		const layoutPoll = new PollBuilder({ layout_type: 2 as never })
			.setQuestion({ text: 'Continue?' })
			.addAnswers({ text: 'Yes' });

		expect(layoutPoll.toJSON().layout_type).toBe(2);
		expect(new PollBuilder().data.layout_type).toBe(1);
	});

	test('RadioGroup validates builder options through option toJSON', () => {
		const option = new RadioGroupOption({ value: 'general', label: 'General' });
		delete (option.data as { value?: string }).value;
		const menu = new RadioGroup()
			.setCustomId('topics')
			.setOptions(option, new RadioGroupOption({ label: 'Other', value: 'other' }));

		expectSeyfertCode(() => menu.toJSON(), 'MISSING_RADIO_GROUP_OPTION_VALUE', 'RadioGroupOption');
	});
});
