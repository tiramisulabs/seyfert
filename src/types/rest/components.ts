import type {
	APIButtonComponent,
	APICollapsibleComponent,
	APICollapsibleItem,
	APICollapsibleItemComponents,
	APIContainerComponent,
	APIContainerComponents,
	APIFileComponent,
	APIMediaGalleryComponent,
	APIMediaGalleryItems,
	APIOverflowMenuComponent,
	APISectionComponent,
	APIThumbnailComponent,
	APITopLevelComponent,
	APIUnfurledMediaItem,
} from '../payloads/components';

/** Media fields accepted when sending components. Discord supplies the remaining fields in responses. */
export type RESTAPIUnfurledMediaItem = Pick<APIUnfurledMediaItem, 'url'>;

/** Thumbnail payload with only app-configurable media fields. */
export interface RESTAPIThumbnailComponent extends Omit<APIThumbnailComponent, 'media'> {
	media: RESTAPIUnfurledMediaItem;
}

/** Gallery item payload with only app-configurable media fields. */
export interface RESTAPIMediaGalleryItems extends Omit<APIMediaGalleryItems, 'media'> {
	media: RESTAPIUnfurledMediaItem;
}

/** Gallery payload containing outbound media items. */
export interface RESTAPIMediaGalleryComponent extends Omit<APIMediaGalleryComponent, 'items'> {
	items: RESTAPIMediaGalleryItems[];
}

/** File payload with only app-configurable media fields. */
export interface RESTAPIFileComponent extends Omit<APIFileComponent, 'file'> {
	file: RESTAPIUnfurledMediaItem;
}

/** Section payload whose thumbnail accessory uses outbound media fields. */
export interface RESTAPISectionComponent extends Omit<APISectionComponent, 'accessory'> {
	accessory: APIButtonComponent | RESTAPIThumbnailComponent | APIOverflowMenuComponent;
}

/** Component payloads accepted inside a collapsible item. */
export type RESTAPICollapsibleItemComponents =
	| Exclude<APICollapsibleItemComponents, APISectionComponent | APIMediaGalleryComponent | APIFileComponent>
	| RESTAPISectionComponent
	| RESTAPIMediaGalleryComponent
	| RESTAPIFileComponent;

/** Collapsible item payload containing outbound components. */
export interface RESTAPICollapsibleItem extends Omit<APICollapsibleItem, 'components'> {
	components: RESTAPICollapsibleItemComponents[];
}

/** Collapsible payload containing outbound items. */
export interface RESTAPICollapsibleComponent extends Omit<APICollapsibleComponent, 'items'> {
	items: RESTAPICollapsibleItem[];
}

/** Component payloads accepted inside a container. */
export type RESTAPIContainerComponents =
	| Exclude<
			APIContainerComponents,
			| APISectionComponent
			| APIMediaGalleryComponent
			| APIFileComponent
			| APIThumbnailComponent
			| APICollapsibleComponent
	  >
	| RESTAPISectionComponent
	| RESTAPIMediaGalleryComponent
	| RESTAPIFileComponent
	| RESTAPIThumbnailComponent
	| RESTAPICollapsibleComponent;

/** Container payload containing outbound components. */
export interface RESTAPIContainerComponent extends Omit<APIContainerComponent, 'components'> {
	components: RESTAPIContainerComponents[];
}

/** Top-level component payloads accepted when sending or editing messages. */
export type RESTAPITopLevelComponent =
	| Exclude<
			APITopLevelComponent,
			| APIContainerComponent
			| APISectionComponent
			| APIMediaGalleryComponent
			| APIFileComponent
			| APICollapsibleComponent
	  >
	| RESTAPIContainerComponent
	| RESTAPISectionComponent
	| RESTAPIMediaGalleryComponent
	| RESTAPIFileComponent
	| RESTAPICollapsibleComponent;
