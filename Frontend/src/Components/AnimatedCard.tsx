import type { ReactNode } from 'react';
import { motion } from 'framer-motion';

export default function AnimatedCard({ children }: { children: ReactNode }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.16 }}
      className="w-full"
    >
      {children}
    </motion.div>
  );
}
