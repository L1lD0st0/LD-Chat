<script lang="ts">
  /**
   * LD Chat AppLogo — tek kaynak marka logo component'i.
   * Kaynak: static/brand/ld-chat-logo.svg
   * Her yerde (onboarding, splash, sidebar, hakkında, ayarlar) aynı logo
   * kullanılır; buradan değiştirmek tüm uygulamaya yayılır.
   */
  let {
    size = 56,
    radius = 12,
    alt = 'LD Chat',
    title,
    class: className = '',
  }: {
    size?: number;
    /** Köşe yuvarlaklığı (px). */
    radius?: number;
    alt?: string;
    title?: string;
    class?: string;
  } = $props();

  let computedRadius = $derived(radius ?? Math.max(8, Math.round(size * 0.22)));
</script>

<img
  src="/brand/ld-chat-logo.svg"
  {alt}
  {title}
  class="veil-app-logo {className}"
  style:width="{size}px"
  style:height="{size}px"
  style:border-radius="{computedRadius}px"
  draggable="false"
/>

<style>
  .veil-app-logo {
    display: inline-block;
    object-fit: cover;
    flex-shrink: 0;
    overflow: hidden;
    user-select: none;
    -webkit-user-drag: none;
    transition: transform var(--t-fast), box-shadow var(--t-fast), border-radius var(--t-fast);
  }
</style>
