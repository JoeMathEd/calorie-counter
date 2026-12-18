# Install once if you don't have it:
# install.packages("magick")

library(magick)

# Update this path to wherever you saved the downloaded JPEG
input_file <- "icon_downloaded.jpeg"

img <- image_read(input_file) |>
  image_convert(format = "png")

# Center-crop to a square if the original isn't 1:1
info <- image_info(img)
side <- min(info$width, info$height)
img_sq <- img |>
  image_crop(
    geometry = sprintf("%dx%d+%d+%d",
                       side, side,
                       (info$width - side) %/% 2,
                       (info$height - side) %/% 2)
  )

# Write both sizes to your current working directory (or add a folder path)
img_sq |>
  image_resize("512x512!") |>
  image_write("../icon-512.png", format = "png")

img_sq |>
  image_resize("192x192!") |>
  image_write("../icon-192.png", format = "png")
