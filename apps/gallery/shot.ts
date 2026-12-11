export interface Size {
  readonly width: number
  readonly height: number
}

export interface Shot extends Size {
  readonly id: string
  readonly area: string
  readonly name: string
  readonly focus: Size | null
}

export interface Video {
  readonly id: string
  readonly name: string
}

export interface GalleryData {
  readonly shots: ReadonlyArray<Shot>
  readonly videos: ReadonlyArray<Video>
  readonly only: string | null
  readonly capturedAt: string
  readonly capturedOn: string
}
