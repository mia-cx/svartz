<!-- Says which page the content around it is on. -->
<script lang="ts">
	import { getContentPage } from '../../content-page.js';

	const page = getContentPage();
</script>

<p>On: {page()?.title ?? 'no title'}</p>
