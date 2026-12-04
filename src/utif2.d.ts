declare module 'utif2' {
  export interface IFD {
    width: number;
    height: number;
    t258?: number[]; // BitsPerSample
    t277?: number[]; // SamplesPerPixel
    [key: string]: unknown;
  }

  export function decode(buffer: ArrayBuffer | Uint8Array): IFD[];
  export function decodeImage(buffer: ArrayBuffer | Uint8Array, ifd: IFD): void;
  export function toRGBA8(ifd: IFD): Uint8Array;
}
