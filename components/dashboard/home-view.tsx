"use client"

import React, { useEffect, useState } from "react"
import Image from "next/image"
import { Flame, Package, Loader2 } from "lucide-react"
import { getHomeTrendingProducts } from "@/app/actions/product-actions"
import { getPublicEcommerceBanners } from "@/app/actions/master-data-actions"
import { getEcommerceBannerMetadata } from "@/lib/master-data"
import { formatCurrency } from "@/lib/utils"

interface TrendingProduct {
  id: number
  name: string
  category_name?: string | null
  image_urls?: string[] | string | null
  image_url?: string | null
  mrp?: number | string | null
  msp?: number | string | null
}

function getProductImageUrl(product: TrendingProduct): string | null {
  if (Array.isArray(product.image_urls)) {
    const first = product.image_urls.find((u) => typeof u === "string" && u.trim().length > 0)
    if (first) return first
  } else if (typeof product.image_urls === "string" && product.image_urls.trim()) {
    try {
      const parsed = JSON.parse(product.image_urls)
      if (Array.isArray(parsed)) {
        const first = parsed.find((u) => typeof u === "string" && u.trim().length > 0)
        if (first) return first
      }
    } catch {
      // ignore malformed JSON
    }
  }
  return typeof product.image_url === "string" && product.image_url.trim() ? product.image_url : null
}

interface EcomBanner {
  id: number
  name?: string | null
  imageUrl: string
}

interface HomeViewProps {
  userId?: number
  currency?: string
}

export default function HomeView({ userId, currency = "AED" }: HomeViewProps) {
  const [products, setProducts] = useState<TrendingProduct[]>([])
  const [banners, setBanners] = useState<EcomBanner[]>([])
  const [activeBannerIndex, setActiveBannerIndex] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false

    async function loadHomeData() {
      setLoading(true)
      setError(null)
      try {
        const [trendingRes, bannersRes] = await Promise.all([
          getHomeTrendingProducts(userId, 10),
          getPublicEcommerceBanners(),
        ])
        if (cancelled) return

        if (bannersRes.success && Array.isArray(bannersRes.data)) {
          const validBanners: EcomBanner[] = bannersRes.data
            .filter((b) => b.is_active !== false)
            .map((b) => {
              const meta = getEcommerceBannerMetadata(b.metadata)
              const url = meta.imageUrl || meta.images?.[0]?.url || ""
              return { id: b.id, name: b.name, imageUrl: url }
            })
            .filter((b) => b.imageUrl.trim().length > 0)
          setBanners(validBanners)
          setActiveBannerIndex(0)
        }

        if (trendingRes.success && Array.isArray(trendingRes.data)) {
          setProducts((trendingRes.data as TrendingProduct[]).slice(0, 10))
        } else {
          setError(trendingRes.message || "Failed to load trending products")
        }
      } catch (err) {
        if (!cancelled) {
          setError("Failed to load trending products")
        }
      } finally {
        if (!cancelled) {
          setLoading(false)
        }
      }
    }

    loadHomeData()
    return () => {
      cancelled = true
    }
  }, [userId])

  useEffect(() => {
    if (banners.length <= 1) return
    const timer = setInterval(() => {
      setActiveBannerIndex((prev) => (prev + 1) % banners.length)
    }, 4000)
    return () => clearInterval(timer)
  }, [banners.length])

  const activeBanner = banners[activeBannerIndex]

  if (loading) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center p-6">
        <Loader2 className="h-8 w-8 animate-spin text-orange-500" />
      </div>
    )
  }

  return (
    <div className="space-y-6 p-4 sm:p-6">
      {activeBanner && activeBanner.imageUrl && (
        <div className="relative w-full overflow-hidden rounded-xl border border-border bg-muted/20 shadow-sm">
          <Image
            key={activeBanner.id}
            src={activeBanner.imageUrl}
            alt={activeBanner.name || "Promotional Banner"}
            width={0}
            height={0}
            sizes="100vw"
            className="h-auto w-full max-h-[420px] object-contain transition-opacity duration-500"
            priority
            unoptimized={activeBanner.imageUrl.includes("blob.vercel-storage.com")}
          />
          {banners.length > 1 && (
            <div className="absolute bottom-2.5 left-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-black/40 px-2.5 py-1 backdrop-blur-sm">
              {banners.map((banner, idx) => (
                <button
                  key={banner.id}
                  type="button"
                  onClick={() => setActiveBannerIndex(idx)}
                  aria-label={`Show banner ${idx + 1}`}
                  className={`h-2 rounded-full transition-all ${
                    idx === activeBannerIndex ? "w-5 bg-white" : "w-2 bg-white/50 hover:bg-white/80"
                  }`}
                />
              ))}
            </div>
          )}
        </div>
      )}

      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-orange-100 text-orange-600">
            <Flame className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-xl font-bold tracking-tight text-gray-900">Trending Products</h1>
          </div>
        </div>
      </div>

      {error ? (
        <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          {error}
        </div>
      ) : products.length === 0 ? (
        <div className="flex min-h-[260px] flex-col items-center justify-center rounded-xl border border-dashed border-gray-200 bg-gray-50/60 p-8 text-center">
          <Package className="mb-2 h-10 w-10 text-gray-400" />
          <p className="text-sm font-medium text-gray-700">No trending products found</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Mark products as trending to see them featured here.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5">
          {products.map((product) => {
            const mrp = Number(product.mrp ?? 0)
            const msp = Number(product.msp ?? 0)
            const imageUrl = getProductImageUrl(product)

            return (
              <div
                key={product.id}
                className="group flex flex-col overflow-hidden rounded-xl border border-border bg-card shadow-sm transition-shadow hover:shadow-md"
              >
                <div className="relative aspect-square w-full overflow-hidden bg-muted/40">
                  {imageUrl ? (
                    <Image
                      src={imageUrl}
                      alt={product.name}
                      fill
                      className="object-cover transition-transform duration-300 group-hover:scale-105"
                      unoptimized={imageUrl.includes("blob.vercel-storage.com")}
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-gray-300">
                      <Package className="h-12 w-12" />
                    </div>
                  )}
                </div>

                <div className="flex flex-1 flex-col justify-between p-3.5">
                  <div className="space-y-1">
                    {product.category_name && (
                      <span className="inline-block rounded-full bg-orange-50 px-2 py-0.5 text-[10px] font-medium text-orange-700">
                        {product.category_name}
                      </span>
                    )}
                    <h2 className="line-clamp-2 text-sm font-semibold text-gray-900" title={product.name}>
                      {product.name}
                    </h2>
                  </div>

                  <div className="mt-3 grid grid-cols-2 gap-2 border-t border-border/60 pt-2.5 text-xs">
                    <div>
                      <p className="text-[10px] uppercase tracking-wide text-muted-foreground">MRP</p>
                      <p className="font-semibold text-gray-700">
                        {formatCurrency(mrp, currency)}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="text-[10px] uppercase tracking-wide text-muted-foreground">MSP</p>
                      <p className="font-bold text-emerald-700">
                        {formatCurrency(msp, currency)}
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
