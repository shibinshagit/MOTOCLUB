"use client"

import { useEffect, useState } from "react"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { useToast } from "@/hooks/use-toast"
import {
  getLinkedPartyBalance,
  linkCustomerAndSupplier,
  linkSupplierToCustomer,
  listLinkableCustomers,
  listLinkableSuppliers,
} from "@/app/actions/cross-settle-actions"
import { Link2 } from "lucide-react"

interface PartyLinkSelectProps {
  mode: "customer" | "supplier"
  entityId: number
  userId?: number
  onLinkedChange?: () => void
}

export function PartyLinkSelect({ mode, entityId, userId, onLinkedChange }: PartyLinkSelectProps) {
  const { toast } = useToast()
  const [options, setOptions] = useState<Array<{ id: number; name: string; phone?: string }>>([])
  const [selectedId, setSelectedId] = useState<string>("none")
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!entityId) return
    let active = true
    setLoading(true)

    Promise.all([
      getLinkedPartyBalance(mode === "customer" ? { customerId: entityId } : { supplierId: entityId }),
      mode === "customer" ? listLinkableSuppliers(userId) : listLinkableCustomers(),
    ])
      .then(([balRes, listRes]) => {
        if (!active) return
        if (listRes.success && listRes.data) {
          setOptions(listRes.data)
        }
        if (balRes.success && balRes.data?.linked) {
          const linkedId = mode === "customer" ? balRes.data.supplierId : balRes.data.customerId
          setSelectedId(linkedId ? String(linkedId) : "none")
        } else {
          setSelectedId("none")
        }
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [mode, entityId, userId])

  const handleChange = async (value: string) => {
    setSelectedId(value)
    setSaving(true)
    const targetId = value === "none" ? null : Number(value)

    const res =
      mode === "customer"
        ? await linkCustomerAndSupplier(entityId, targetId)
        : await linkSupplierToCustomer(entityId, targetId)

    setSaving(false)
    if (res.success) {
      toast({
        title: targetId ? "Party Linked" : "Party Unlinked",
        description: targetId
          ? `Linked as same party for Cross Settle.`
          : `Removed linked party.`,
      })
      onLinkedChange?.()
    } else {
      toast({
        title: "Error",
        description: res.message || "Failed to update party link",
        variant: "destructive",
      })
    }
  }

  return (
    <div className="space-y-1.5 pt-2 border-t">
      <Label className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <Link2 className="h-3.5 w-3.5" />
        {mode === "customer" ? "Linked Supplier (Same Party)" : "Linked Customer (Same Party)"}
      </Label>
      <Select
        key={`${entityId}-${selectedId}-${options.length}`}
        value={selectedId}
        onValueChange={handleChange}
        disabled={loading || saving}
      >
        <SelectTrigger className="h-9">
          <SelectValue placeholder={loading ? "Loading..." : "Select if same party..."} />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="none">None (Not linked)</SelectItem>
          {options.map((opt) => (
            <SelectItem key={opt.id} value={String(opt.id)}>
              {opt.name}
              {opt.phone ? ` (${opt.phone})` : ""}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}
