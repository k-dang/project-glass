import { cn } from "cn"
import { type ShaderDefinition, ShaderSurface } from "./ShaderSurface"

const fragmentShader = `#version 300 es
precision highp float;
uniform vec2 size;
uniform float time;
uniform float presence;
uniform vec3 tint;
out vec4 color;

const float bayer[16] = float[16](
  0.0, 8.0, 2.0, 10.0,
  12.0, 4.0, 14.0, 6.0,
  3.0, 11.0, 1.0, 9.0,
  15.0, 7.0, 13.0, 5.0
);

void main() {
  vec2 cell = floor(gl_FragCoord.xy);
  vec2 p = cell / size.y;
  float t = time * 0.05;

  vec2 offset = p - vec2(0.5 * size.x / size.y, 0.56);
  float apart = length(offset / vec2(0.48, 0.24));
  float reach = smoothstep(0.0, 1.0, presence * 4.0 + min(apart, 3.0) - 3.0);
  float ridge = offset.y - 0.28 * sin(3.5 * offset.x - t) - 0.06 * sin(8.0 * offset.x + t);
  float density = 0.04 + exp(-abs(ridge) * (ridge > 0.0 ? 23.0 : 5.0));
  float level = clamp(density * reach * mix(0.75, 1.0, p.y), 0.0, 1.0) * 4.0;

  ivec2 b = ivec2(mod(cell, 4.0));
  float threshold = (bayer[b.y * 4 + b.x] + 0.5) / 16.0;
  float tone = floor(level + threshold);

  if (tone < 1.0) discard;
  float alpha = (0.08 + 0.04 * tone) * mix(0.38, 1.0, smoothstep(0.25, 1.25, apart));
  color = vec4(tint * alpha, alpha);
}`

const cellSize = 6

const entranceSeconds = 1.6

const swatch = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext(
  "2d",
  { willReadFrequently: true },
)

const rgbOf = (cssColor: string) => {
  if (swatch === null) return new Float32Array([1, 1, 1])

  swatch.fillStyle = cssColor
  swatch.fillRect(0, 0, 1, 1)

  return Float32Array.from(swatch.getImageData(0, 0, 1, 1).data.subarray(0, 3), (v) => v / 255)
}

const easeOut = (progress: number) => 1 - (1 - Math.min(progress, 1)) ** 3

const glow: ShaderDefinition = {
  canvasClassName:
    "block [image-rendering:pixelated] [mask-image:radial-gradient(circle_closest-side,#000_50%,transparent_65%)] [mask-size:var(--cell)_var(--cell)]",
  fragmentShader,
  framesPerSecond: 15,
  stillSeconds: entranceSeconds,
  setup: ({ canvas, gl, uniform, paint }, host) => {
    const size = uniform("size")
    const time = uniform("time")
    const presence = uniform("presence")
    const tint = uniform("tint")

    return {
      resize: ({ deviceWidth, deviceHeight, pixelRatio }) => {
        const cell = Math.max(1, Math.round(cellSize * pixelRatio))
        canvas.width = Math.ceil(deviceWidth / cell)
        canvas.height = Math.ceil(deviceHeight / cell)
        canvas.style.width = `${(canvas.width * cell) / pixelRatio}px`
        canvas.style.height = `${(canvas.height * cell) / pixelRatio}px`
        canvas.style.setProperty("--cell", `${cell / pixelRatio}px`)
        gl.uniform2f(size, canvas.width, canvas.height)
      },
      restyle: () => gl.uniform3fv(tint, rgbOf(getComputedStyle(host).color)),
      draw: (seconds) => {
        gl.uniform1f(time, seconds)
        gl.uniform1f(presence, easeOut(seconds / entranceSeconds))
        paint()
      },
    }
  },
}

export function DitherGlow(props: { className?: string }) {
  return (
    <ShaderSurface
      definition={glow}
      className={cn("overflow-hidden text-foreground", props.className)}
    />
  )
}
