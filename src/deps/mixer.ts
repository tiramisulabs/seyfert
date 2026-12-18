import { mergeLazyKeys } from '../structures/extra/lazy';

const IgnoredProps = ['constructor', 'prototype', 'name'];
export function copyProperties(target: InstanceType<TypeClass>, source: TypeClass) {
	const keys = Reflect.ownKeys(source);
	for (const key of keys) {
		if (IgnoredProps.includes(key as string)) continue;
		if (key in target) continue;
		const descriptor = Object.getOwnPropertyDescriptor(source, key);
		if (descriptor) {
			Object.defineProperty(target, key, descriptor);
		}
	}
}

/**
 * Mixins contribute prototype members only (methods, getters and lazy properties): they are copied onto the mixed
 * class once, so building an instance never constructs the mixins. Members the base class chain already has win.
 */
export function Mixin<T, C extends TypeClass[]>(...mixins: C): C[number] & T {
	const Base = mixins[0];

	class MixedClass extends Base {}

	for (const mixin of mixins.slice(1)) {
		let proto = mixin.prototype;
		while (proto && proto !== Object.prototype) {
			copyProperties(MixedClass.prototype, proto);
			proto = Object.getPrototypeOf(proto);
		}
	}
	mergeLazyKeys(MixedClass.prototype, ...mixins.slice(1).map(mixin => mixin.prototype));

	return MixedClass as C[number] & T;
}

// https://github.com/tannerntannern/ts-mixer
export type TypeClass<InstanceType = object, StaticType = object> = (abstract new (
	...args: any[]
) => InstanceType) &
	StaticType;

export const mix =
	(...ingredients: TypeClass[]) =>
	(decoratedClass: any) => {
		ingredients.unshift(decoratedClass);
		const mixedClass = Mixin(...ingredients);
		Object.defineProperty(mixedClass, 'name', {
			value: decoratedClass.name,
			writable: false,
		});
		return mixedClass as any;
	};
