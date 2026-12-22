<!-- A notice's icon, by the name its definition gives. -->
<script lang="ts">
	// Deep imports: the package barrel pulls every icon into SSR.
	import BookOpen from '@lucide/svelte/icons/book-open';
	import Calendar from '@lucide/svelte/icons/calendar';
	import Clock from '@lucide/svelte/icons/clock';
	import Construction from '@lucide/svelte/icons/construction';
	import EyeOff from '@lucide/svelte/icons/eye-off';
	import Flag from '@lucide/svelte/icons/flag';
	import Hammer from '@lucide/svelte/icons/hammer';
	import Heart from '@lucide/svelte/icons/heart';
	import History from '@lucide/svelte/icons/history';
	import Image from '@lucide/svelte/icons/image';
	import Info from '@lucide/svelte/icons/info';
	import Languages from '@lucide/svelte/icons/languages';
	import Lock from '@lucide/svelte/icons/lock';
	import MapPin from '@lucide/svelte/icons/map-pin';
	import Megaphone from '@lucide/svelte/icons/megaphone';
	import OctagonAlert from '@lucide/svelte/icons/octagon-alert';
	import Quote from '@lucide/svelte/icons/quote';
	import Scale from '@lucide/svelte/icons/scale';
	import Shield from '@lucide/svelte/icons/shield';
	import Sprout from '@lucide/svelte/icons/sprout';
	import Star from '@lucide/svelte/icons/star';
	import Swords from '@lucide/svelte/icons/swords';
	import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
	import Trophy from '@lucide/svelte/icons/trophy';
	import Users from '@lucide/svelte/icons/users';
	import type { NoticeIconName } from './notices.js';

	let { icon }: { icon: NoticeIconName } = $props();

	const ICONS = {
		'book-open': BookOpen,
		calendar: Calendar,
		clock: Clock,
		construction: Construction,
		'eye-off': EyeOff,
		flag: Flag,
		hammer: Hammer,
		heart: Heart,
		history: History,
		image: Image,
		info: Info,
		languages: Languages,
		lock: Lock,
		'map-pin': MapPin,
		megaphone: Megaphone,
		'octagon-alert': OctagonAlert,
		quote: Quote,
		scale: Scale,
		shield: Shield,
		sprout: Sprout,
		star: Star,
		swords: Swords,
		'triangle-alert': TriangleAlert,
		trophy: Trophy,
		users: Users
	} satisfies Record<NoticeIconName, unknown>;

	const Icon = $derived(ICONS[icon]);
</script>

<Icon size="1em" strokeWidth={1.75} />
