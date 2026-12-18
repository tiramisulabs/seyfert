import { ComponentType, type RESTAPIThumbnailComponent, type ThumbnailSize } from '../types';
import { BaseComponentBuilder } from './Base';

/**
 * Represents a thumbnail component builder.
 * Used to display a small image preview, often alongside other content.
 * @example
 * ```ts
 * const thumbnail = new Thumbnail()
 *  .setMedia('https://example.com/thumbnail.jpg')
 *  .setDescription('A cool thumbnail');
 * ```
 */
export class Thumbnail extends BaseComponentBuilder<RESTAPIThumbnailComponent> {
	/**
	 * Constructs a new Thumbnail component.
	 * @param data Optional initial data for the thumbnail component.
	 */
	constructor(data: Partial<RESTAPIThumbnailComponent> = {}) {
		super({ type: ComponentType.Thumbnail, ...data });
	}

	/**
	 * Sets whether the thumbnail should be visually marked as a spoiler.
	 * @param spoiler Whether the thumbnail is a spoiler (defaults to true).
	 * @returns The updated Thumbnail instance.
	 */
	setSpoiler(spoiler = true) {
		this.data.spoiler = spoiler;
		return this;
	}

	/**
	 * Sets the description for the thumbnail.
	 * @param description The description text. Can be undefined to remove the description.
	 * @returns The updated Thumbnail instance.
	 */
	setDescription(description: string | undefined) {
		this.data.description = description;
		return this;
	}

	/**
	 * Sets the ID for the thumbnail component.
	 * @param id The ID to set.
	 * @returns The updated Thumbnail instance.
	 */
	setId(id: number) {
		this.data.id = id;
		return this;
	}

	/**
	 * Sets how large the thumbnail displays.
	 * @param size The thumbnail size. Responsive sizes shrink on narrower layouts, such as mobile.
	 * @returns The updated Thumbnail instance.
	 */
	setSize(size: ThumbnailSize | undefined) {
		this.data.size = size;
		return this;
	}

	/**
	 * Sets the media URL for the thumbnail.
	 * @param url The URL of the image to display as a thumbnail.
	 * @returns The updated Thumbnail instance.
	 */
	setMedia(url: string) {
		this.data.media = { url };
		return this;
	}

	/** Serializes media with only the URL, omitting metadata supplied by Discord. */
	toJSON(): RESTAPIThumbnailComponent {
		const data = super.toJSON();
		if (data.media) data.media = { url: data.media.url };
		return data;
	}
}
