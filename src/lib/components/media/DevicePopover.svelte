<script lang="ts">
  import { onMount } from 'svelte';
  import Icon from '$lib/components/ui/Icon.svelte';
  import {
    acquireMediaDevices,
    deviceLabel,
    mediaDevicesStore,
    refreshMediaDevices,
    type MediaDeviceLists,
  } from '$lib/stores/mediaDevices';

  interface Props {
    open: boolean;
    kind: 'audioinput' | 'audiooutput' | 'videoinput';
    currentDeviceId?: string | null;
    onselect: (deviceId: string) => void;
    onclose: () => void;
  }

  let { open, kind, currentDeviceId = null, onselect, onclose }: Props = $props();

  const devices = $derived($mediaDevicesStore as MediaDeviceLists);

  const list = $derived.by(() => {
    if (kind === 'audioinput') return devices.inputs;
    if (kind === 'audiooutput') return devices.outputs;
    return devices.cameras;
  });

  const title = $derived(
    kind === 'audioinput' ? 'GİRİŞ CİHAZI' : kind === 'audiooutput' ? 'ÇIKIŞ CİHAZI' : 'KAMERA CİHAZI'
  );
  const emptyText = $derived(
    kind === 'videoinput' ? 'Kamera bulunamadı' : 'Cihaz bulunamadı'
  );

  onMount(() => {
    const release = acquireMediaDevices();
    return release;
  });

  $effect(() => {
    if (open) void refreshMediaDevices();
  });

  function select(device: MediaDeviceInfo) {
    onselect(device.deviceId);
    onclose();
  }
</script>

{#if open}
  <div class="device-pop" role="dialog" aria-label={title} tabindex="-1" data-popover-root onmousedown={(e) => e.stopPropagation()}>
    <div class="device-pop-title">{title}</div>
    {#if list.length === 0}
      <div class="device-pop-empty">{devices.loaded ? emptyText : 'Cihazlar aranıyor…'}</div>
    {:else}
      <div class="device-pop-list">
        {#each list as device, index (device.deviceId || index)}
          {@const isActive = currentDeviceId === device.deviceId || (!currentDeviceId && index === 0)}
          <button
            type="button"
            class="device-row"
            class:active={isActive}
            onclick={() => select(device)}
            title={deviceLabel(device, index)}
          >
            <span class="device-row-label">{deviceLabel(device, index)}</span>
            {#if isActive}
              <span class="device-row-check"><Icon name="check" size={14} /></span>
            {/if}
          </button>
        {/each}
      </div>
    {/if}
  </div>
{/if}

<style>
  .device-pop {
    position: absolute;
    left: 0;
    bottom: calc(100% + 8px);
    width: 260px;
    padding: 6px;
    background: #14181f;
    border: 1px solid #252b36;
    border-radius: 12px;
    box-shadow: 0 18px 40px rgba(0, 0, 0, 0.55);
    z-index: var(--z-popover);
  }
  .device-pop-title {
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: #9ca3af;
    padding: 6px 10px;
  }
  .device-pop-list {
    display: flex;
    flex-direction: column;
    gap: 1px;
    max-height: 240px;
    overflow-y: auto;
  }
  .device-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    width: 100%;
    padding: 8px 10px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: #d1d5db;
    font-size: 13px;
    text-align: left;
    cursor: pointer;
    transition: background-color 0.12s ease, color 0.12s ease;
  }
  .device-row:hover {
    background: #1c212b;
    color: #ffffff;
  }
  .device-row.active {
    background: rgba(16, 185, 129, 0.1);
    color: #ffffff;
    font-weight: 600;
  }
  .device-row-label {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .device-row-check {
    color: #10b981;
    display: inline-flex;
    flex-shrink: 0;
  }
  .device-pop-empty {
    padding: 10px;
    font-size: 12px;
    color: #9ca3af;
  }
</style>
