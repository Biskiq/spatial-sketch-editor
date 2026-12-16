<script lang="ts">
  import { T } from '@threlte/core';
  import { untrack } from 'svelte';
  import { BoxGeometry } from 'three';
  import type { MaterialId } from '$lib/types/materials';
  import type { Vec3 } from '$lib/types/scene';
  import CatalogueMaterial from '../materials/CatalogueMaterial.svelte';
  import { doorFrameBoxes } from './door-frame';

  let {
    position,
    rotation = [0, 0, 0] as Vec3,
    width,
    height,
    wallThickness,
    color = '#d6b35f',
    materialId = 'metal-brass-satin' as MaterialId
  }: {
    position: Vec3;
    rotation?: Vec3;
    width: number;
    height: number;
    wallThickness: number;
    color?: string;
    materialId?: MaterialId;
  } = $props();

  const boxes = $derived(doorFrameBoxes({ width, height, wallThickness }));

  /**
   * The frame owns its box geometries. Threlte builds a new object whenever a
   * `<T>`'s `args` change and disposes only on unmount, so each accepted Layout
   * replace would leave every superseded box live on the GPU. These are rebuilt
   * only when a box's size changes, and released on change and on unmount.
   */
  const sizeKey = $derived(boxes.map((box) => box.size.join(',')).join('|'));
  const geometries = $derived.by(() => {
    void sizeKey;
    return untrack(() => boxes.map((box) => new BoxGeometry(...box.size)));
  });
  $effect(() => {
    const owned = geometries;
    return () => {
      for (const geometry of owned) geometry.dispose();
    };
  });
</script>

<T.Group {position} {rotation}>
  {#each boxes as box, index}
    <T.Mesh position={[...box.center]}>
      <T is={geometries[index]} dispose={false} />
      <CatalogueMaterial
        {materialId}
        surfaceSize={[Math.max(box.size[0], box.size[2]), box.size[1]]}
        tint={color}
      />
    </T.Mesh>
  {/each}
</T.Group>
