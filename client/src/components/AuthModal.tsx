import { useEffect, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'

import { useAuth } from '../contexts/AuthContext'
import { renderGoogleButton } from '../lib/googleIdentity'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from './ui/dialog'

export function AuthModal({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const { signInWithGoogle } = useAuth()
  const buttonRef = useRef<HTMLDivElement>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)

  useEffect(() => {
    if (!isOpen || !buttonRef.current) return
    buttonRef.current.innerHTML = ''
    setError(null)
    renderGoogleButton(buttonRef.current, async (credential) => {
      setPending(true)
      try {
        await signInWithGoogle(credential)
        onClose()
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Sign-in failed')
      } finally {
        setPending(false)
      }
    }).catch((err) => setError(err instanceof Error ? err.message : 'Sign-in unavailable'))
  }, [isOpen, onClose, signInWithGoogle])

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="rounded-none border-border sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="text-2xl font-bold uppercase tracking-tighter">Sign in</DialogTitle>
          <DialogDescription>
            Use your Google account to keep your bag, wishlist and orders together.
          </DialogDescription>
        </DialogHeader>

        <div className="py-6 flex flex-col items-center gap-4">
          {pending ? (
            <Loader2 className="h-6 w-6 animate-spin" />
          ) : (
            <div ref={buttonRef} />
          )}
          {error && <p className="text-xs text-destructive text-center">{error}</p>}
        </div>

        <p className="text-[11px] text-muted-foreground leading-relaxed">
          By continuing, you agree to our Privacy Policy. We store only the details needed to
          fulfil your order, in line with the Data Privacy Act.
        </p>
      </DialogContent>
    </Dialog>
  )
}
