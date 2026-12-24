"use client"

import { Layers } from "lucide-react"

export default function ProductCombosTab() {
  return (
    <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-6">
      <div className="flex items-center gap-3 mb-2">
        <div className="p-2 rounded-lg bg-slate-100 text-slate-700">
          <Layers className="h-5 w-5" />
        </div>
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Product Combos</h2>
          <p className="text-sm text-slate-500">Create and manage product combos</p>
        </div>
      </div>
    </div>
  )
}
