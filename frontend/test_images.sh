#!/bin/bash
urls=(
  "https://images.unsplash.com/photo-1526374965328-7f61d4dc18c5"
  "https://images.unsplash.com/photo-1550751827-4bd374c3f58b"
  "https://images.unsplash.com/photo-1639322537228-f710d846310a"
  "https://images.unsplash.com/photo-1558494949-ef010cbdcc31"
  "https://images.unsplash.com/photo-1614850523459-c2f4c699c52e"
  "https://images.unsplash.com/photo-1517420704952-d9f39e95b43e"
  "https://images.unsplash.com/photo-1551288049-bebda4e38f71"
  "https://images.unsplash.com/photo-1518770660439-4636190af475"
  "https://images.unsplash.com/photo-1505330622279-bf7d7fc918f4"
  "https://images.unsplash.com/photo-1525547719571-a2d4ac8945e2"
)
for url in "${urls[@]}"; do
  status=$(curl -s -o /dev/null -w "%{http_code}" "$url")
  echo "$status $url"
done
