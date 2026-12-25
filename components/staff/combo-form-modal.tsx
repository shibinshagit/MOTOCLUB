"use client"

import { useState, useEffect, useMemo } from "react"
import { X, Search, Plus, Trash2, Loader2, Tag, ImagePlus } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { Switch } from "@/components/ui/switch"
import { useToast } from "@/components/ui/use-toast"
import {
  ComboProductOption,
  ProductCombo,
  calculateComboTotals,
  calculateOfferPrice,
} from "@/lib/combo-utils"
import {
  createProductCombo,
  getComboProductOptions,
  updateProductCombo,
} from "@/app/actions/combo-actions"
import { uploadProductFileFromClient } from "@/lib/blob-client-upload"

interface SelectedComboItem {
  key: string
  product_id: number
  variant_id: number | null
  product_name: string
  variant_name: string | null
  original_price: number
  discount_percentage: number
  quantity: number
  variants: ComboProductOption["variants"]
}

interface ComboFormModalProps {
  isOpen: boolean
  onClose: () => void
  onSaved: () => void
  editingCombo?: ProductCombo | null
}

export default function ComboFormModal({
  isOpen,
  onClose,
  onSaved,
  editingCombo,
}: ComboFormModalProps) {
  const { toast } = useToast()
  const [name, setName] = useState("")
  const [description, setDescription] = useState("")
  const [imageUrl, setImageUrl] = useState<string | null>(null)
  const [isUploadingImage, setIsUploadingImage] = useState(false)
  const [isActive, setIsActive] = useState(true)
  const [startDate, setStartDate] = useState("")
  const [endDate, setEndDate] = useState("")
  const [items, setItems] = useState<SelectedComboItem[]>([])

  const [searchQuery, setSearchQuery] = useState("")
  const [productOptions, setProductOptions] = useState<ComboProductOption[]>([])
  const [isLoadingProducts, setIsLoadingProducts] = useState(false)
  const [isSaving, setIsSaving] = useState(false)

  useEffect(() => {
    if (!isOpen) return
    if (editingCombo) {
      setName(editingCombo.name)
      setDescription(editingCombo.description || "")
      setImageUrl(editingCombo.image_url || null)
      setIsActive(editingCombo.is_active)
      setStartDate(editingCombo.start_date ? editingCombo.start_date.slice(0, 10) : "")
      setEndDate(editingCombo.end_date ? editingCombo.end_date.slice(0, 10) : "")
      setItems(
        editingCombo.items.map((item, idx) => ({
          key: `${item.product_id}-${item.variant_id || "base"}-${idx}`,
          product_id: item.product_id,
          variant_id: item.variant_id || null,
          product_name: item.product_name || "Product",
          variant_name: item.variant_name || null,
          original_price: Number(item.original_price),
          discount_percentage: Number(item.discount_percentage),
          quantity: Number(item.quantity) || 1,
          variants: item.variants || [],
        }))
      )
    } else {
      setName("")
      setDescription("")
      setImageUrl(null)
      setIsActive(true)
      setStartDate("")
      setEndDate("")
      setItems([])
    }
    setSearchQuery("")
  }, [isOpen, editingCombo])

  useEffect(() => {
    if (!isOpen) return
    const timer = setTimeout(async () => {
      setIsLoadingProducts(true)
      const res = await getComboProductOptions(searchQuery)
      if (res.success && res.products) {
        setProductOptions(res.products)
      }
      setIsLoadingProducts(false)
    }, 250)
    return () => clearTimeout(timer)
  }, [isOpen, searchQuery])

  const totals = useMemo(() => calculateComboTotals(items), [items])

  if (!isOpen) return null

  const handleAddProduct = (product: ComboProductOption, variantId: number | null = null) => {
    const variant = variantId ? product.variants.find((v) => v.id === variantId) : null
    const price = variant ? variant.price : product.price
    const key = `${product.id}-${variantId || "base"}`

    const existing = items.find((i) => i.key === key)
    if (existing) {
      setItems((prev) =>
        prev.map((i) => (i.key === key ? { ...i, quantity: i.quantity + 1 } : i))
      )
      return
    }

    setItems((prev) => [
      ...prev,
      {
        key,
        product_id: product.id,
        variant_id: variantId,
        product_name: product.name,
        variant_name: variant ? variant.variant_name : null,
        original_price: price,
        discount_percentage: 0,
        quantity: 1,
        variants: product.variants,
      },
    ])
  }

  const handleUpdateItem = (key: string, patch: Partial<SelectedComboItem>) => {
    setItems((prev) => prev.map((i) => (i.key === key ? { ...i, ...patch } : i)))
  }

  const handleRemoveItem = (key: string) => {
    setItems((prev) => prev.filter((i) => i.key !== key))
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!name.trim()) {
      toast({ title: "Error", description: "Combo name is required", variant: "destructive" })
      return
    }
    if (items.length === 0) {
      toast({
        title: "Error",
        description: "Please add at least one product to the combo",
        variant: "destructive",
      })
      return
    }
    if (!startDate || !endDate) {
      toast({
        title: "Error",
        description: "Start date and end date are required",
        variant: "destructive",
      })
      return
    }
    if (endDate <= startDate) {
      toast({
        title: "Error",
        description: "End date must be after start date",
        variant: "destructive",
      })
      return
    }

    setIsSaving(true)
    const payload = {
      name: name.trim(),
      description: description.trim() || null,
      image_url: imageUrl,
      is_active: isActive,
      start_date: startDate || null,
      end_date: endDate || null,
      items: items.map((i) => ({
        product_id: i.product_id,
        variant_id: i.variant_id,
        quantity: i.quantity,
        discount_percentage: i.discount_percentage,
        original_price: i.original_price,
      })),
    }

    const res = editingCombo
      ? await updateProductCombo(editingCombo.id, payload)
      : await createProductCombo(payload)

    setIsSaving(false)

    if (res.success) {
      toast({
        title: editingCombo ? "Combo updated" : "Combo created",
        description: `"${name.trim()}" saved successfully.`,
      })
      onSaved()
      onClose()
    } else {
      toast({
        title: "Error",
        description: res.error || "Failed to save combo",
        variant: "destructive",
      })
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              {editingCombo ? "Edit Product Combo" : "Create Product Combo"}
            </h2>
            <p className="text-xs text-slate-500">
              Select products from inventory and apply percentage-wise offers
            </p>
          </div>
          <Button variant="ghost" size="icon" onClick={onClose}>
            <X className="h-5 w-5" />
          </Button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-6 space-y-6">
          {/* Basic Details & Schedule */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label htmlFor="combo-name">Combo Name *</Label>
              <Input
                id="combo-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g., Monsoon Riding Kit"
                required
              />
            </div>

            <div className="flex items-center justify-between border border-slate-200 rounded-lg px-4 py-2.5 self-end">
              <div>
                <Label htmlFor="combo-active" className="text-sm font-medium">
                  Active Status
                </Label>
                <p className="text-xs text-slate-500">Enable or disable this combo</p>
              </div>
              <Switch id="combo-active" checked={isActive} onCheckedChange={setIsActive} />
            </div>

            <div className="space-y-2">
              <Label htmlFor="combo-start-date">Start Date *</Label>
              <Input
                id="combo-start-date"
                type="date"
                value={startDate}
                max={endDate || undefined}
                onChange={(e) => setStartDate(e.target.value)}
                required
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="combo-end-date">End Date *</Label>
              <Input
                id="combo-end-date"
                type="date"
                value={endDate}
                min={startDate || undefined}
                onChange={(e) => setEndDate(e.target.value)}
                required
              />
            </div>

            <div className="md:col-span-2 space-y-2">
              <Label htmlFor="combo-description">Description (Optional)</Label>
              <Textarea
                id="combo-description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Short description of the combo offer..."
                rows={2}
              />
            </div>

            <div className="md:col-span-2 space-y-2">
              <Label>Combo Image (Optional)</Label>
              <div className="flex items-center gap-4">
                {imageUrl ? (
                  <div className="relative h-20 w-20 rounded-lg overflow-hidden border border-slate-200 shrink-0">
                    <img
                      src={imageUrl}
                      alt={name || "Combo preview"}
                      className="h-full w-full object-cover"
                    />
                    <button
                      type="button"
                      onClick={() => setImageUrl(null)}
                      className="absolute top-1 right-1 bg-black/60 text-white rounded-full p-0.5 hover:bg-black/80"
                      aria-label="Remove image"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ) : (
                  <label className="h-20 w-28 rounded-lg border border-dashed border-slate-300 flex flex-col items-center justify-center gap-1 text-xs text-slate-500 hover:bg-slate-50 cursor-pointer shrink-0">
                    {isUploadingImage ? (
                      <Loader2 className="h-5 w-5 animate-spin text-slate-400" />
                    ) : (
                      <>
                        <ImagePlus className="h-5 w-5 text-slate-400" />
                        <span>Upload</span>
                      </>
                    )}
                    <input
                      type="file"
                      accept="image/*"
                      className="hidden"
                      disabled={isUploadingImage}
                      onChange={async (e) => {
                        const file = e.target.files?.[0]
                        if (!file) return
                        setIsUploadingImage(true)
                        try {
                          const url = await uploadProductFileFromClient(
                            file,
                            name.trim() || "combo",
                            "image"
                          )
                          setImageUrl(url)
                        } catch (err: any) {
                          toast({
                            title: "Upload failed",
                            description: err?.message || "Could not upload image",
                            variant: "destructive",
                          })
                        } finally {
                          setIsUploadingImage(false)
                          e.target.value = ""
                        }
                      }}
                    />
                  </label>
                )}
                <p className="text-xs text-slate-500">
                  Upload a combo banner or thumbnail image. Stored in Vercel Blob.
                </p>
              </div>
            </div>
          </div>

          {/* Inventory Product Picker */}
          <div className="space-y-3">
            <Label>Add Products from Inventory</Label>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search products by name or SKU..."
                className="pl-9"
              />
            </div>

            <div className="border border-slate-200 rounded-lg max-h-44 overflow-y-auto divide-y divide-slate-100">
              {isLoadingProducts ? (
                <div className="p-4 text-center text-sm text-slate-500 flex items-center justify-center gap-2">
                  <Loader2 className="h-4 w-4 animate-spin" /> Loading inventory...
                </div>
              ) : productOptions.length === 0 ? (
                <div className="p-4 text-center text-sm text-slate-500">No products found</div>
              ) : (
                productOptions.map((product) => (
                  <div
                    key={product.id}
                    className="p-2.5 flex flex-col gap-2 hover:bg-slate-50"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <p className="text-sm font-medium text-slate-900">{product.name}</p>
                        <p className="text-xs text-slate-500">
                          {product.sku ? `SKU: ${product.sku} • ` : ""}
                          Base Price: ₹{product.price.toLocaleString("en-IN")}
                        </p>
                      </div>
                      {product.variants.length === 0 && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => handleAddProduct(product, null)}
                        >
                          <Plus className="h-3.5 w-3.5 mr-1" /> Add
                        </Button>
                      )}
                    </div>

                    {product.variants.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pl-2">
                        {product.variants.map((v) => (
                          <Button
                            key={v.id}
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 text-xs"
                            onClick={() => handleAddProduct(product, v.id)}
                          >
                            <Plus className="h-3 w-3 mr-1" />
                            {v.variant_name} (₹{v.price.toLocaleString("en-IN")})
                          </Button>
                        ))}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Selected Products & Offer % */}
          <div className="space-y-3">
            <Label>Selected Combo Items ({items.length})</Label>
            {items.length === 0 ? (
              <div className="border border-dashed border-slate-200 rounded-lg p-6 text-center text-sm text-slate-500">
                No products selected yet. Search and add products above.
              </div>
            ) : (
              <div className="space-y-2">
                {items.map((item) => {
                  const offerPrice = calculateOfferPrice(
                    item.original_price,
                    item.discount_percentage
                  )
                  return (
                    <div
                      key={item.key}
                      className="border border-slate-200 rounded-lg p-3 bg-slate-50/50 space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="min-w-[180px] flex-1">
                          <p className="text-sm font-medium text-slate-900">
                            {item.product_name}
                            {item.variant_name ? ` — ${item.variant_name}` : ""}
                          </p>
                          <p className="text-xs text-slate-500">
                            Original: ₹{item.original_price.toLocaleString("en-IN")} → Offer:{" "}
                            <span className="font-semibold text-emerald-700">
                              ₹{offerPrice.toLocaleString("en-IN")}
                            </span>
                          </p>
                        </div>

                        <div className="flex items-center gap-2">
                          <div className="w-20">
                            <Label className="text-[11px] text-slate-500">Qty</Label>
                            <Input
                              type="number"
                              min={1}
                              value={item.quantity}
                              onChange={(e) =>
                                handleUpdateItem(item.key, {
                                  quantity: Math.max(1, Number(e.target.value) || 1),
                                })
                              }
                              className="h-8 text-sm"
                            />
                          </div>

                          <div className="w-24">
                            <Label className="text-[11px] text-slate-500">Offer %</Label>
                            <Input
                              type="number"
                              min={0}
                              max={100}
                              step="0.5"
                              value={item.discount_percentage}
                              onChange={(e) =>
                                handleUpdateItem(item.key, {
                                  discount_percentage: Math.min(
                                    100,
                                    Math.max(0, Number(e.target.value) || 0)
                                  ),
                                })
                              }
                              className="h-8 text-sm"
                            />
                          </div>

                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="text-red-500 hover:text-red-700 hover:bg-red-50 mt-4"
                            onClick={() => handleRemoveItem(item.key)}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      </div>

                      {item.variants.length > 0 && (
                        <div className="pt-1 border-t border-slate-200/70 flex flex-wrap gap-2">
                          <span className="text-[11px] text-slate-500 flex items-center gap-1">
                            <Tag className="h-3 w-3" /> Variant offer prices at{" "}
                            {item.discount_percentage}% off:
                          </span>
                          {item.variants.map((v) => {
                            const vOffer = calculateOfferPrice(v.price, item.discount_percentage)
                            return (
                              <span
                                key={v.id}
                                className="text-[11px] bg-white border border-slate-200 rounded px-2 py-0.5 text-slate-700"
                              >
                                {v.variant_name}: ₹{vOffer.toLocaleString("en-IN")}
                              </span>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </form>

        {/* Live Summary Footer */}
        <div className="border-t border-slate-200 bg-slate-50 px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-4 text-sm">
            <div>
              <span className="text-slate-500">Original Total: </span>
              <span className="line-through text-slate-500">
                ₹{totals.originalTotal.toLocaleString("en-IN")}
              </span>
            </div>
            <div>
              <span className="text-slate-500">Calculated: </span>
              <span className="font-medium text-slate-700">
                ₹{totals.calculatedTotal.toLocaleString("en-IN")}
              </span>
            </div>
            <div>
              <span className="text-slate-500">Combo Offer (Rounded): </span>
              <span className="text-base font-bold text-emerald-700">
                ₹{totals.comboPrice.toLocaleString("en-IN")}
              </span>
            </div>
            {totals.totalSavings > 0 && (
              <span className="text-xs font-medium bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded-full">
                Save ₹{totals.totalSavings.toLocaleString("en-IN")} ({totals.overallDiscountPercent}%)
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 justify-end">
            <Button type="button" variant="outline" onClick={onClose} disabled={isSaving}>
              Cancel
            </Button>
            <Button type="button" onClick={handleSubmit} disabled={isSaving}>
              {isSaving && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              {editingCombo ? "Update Combo" : "Save Combo"}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
